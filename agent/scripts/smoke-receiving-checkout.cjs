#!/usr/bin/env node

// Real receiving adapters and SQL/RMQ, isolated by schema, queue and exchange.
// --interactive keeps the fixture alive for the local storefront browser pass.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync, writeFileSync, unlinkSync } = require("node:fs");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { parseEnv } = require("node:util");
const { createInterface } = require("node:readline");

const root = resolve(__dirname, "../..");
const path = (repo) => resolve(root, repo, "code");
const fulfillmentRoot = path("backend/service/sellgar.fulfillment.service");
const adminRoot = path("backend/gateway/sellgar.admin.gateway");
const clientRoot = path("backend/gateway/sellgar.client.gateway");
const dependencies = createRequire(resolve(fulfillmentRoot, "package.json"));
const adminDependencies = createRequire(resolve(adminRoot, "package.json"));
const clientDependencies = createRequire(resolve(clientRoot, "package.json"));
const load = (base, file) => require(resolve(base, "dist", file));
const suffix = randomUUID().replaceAll("-", "");
const schema = `receiving_checkout_${suffix}`;
const queue = `${schema}.commands`;
const events = `${schema}.events`;
const exchange = `${schema}.exchange`;
const shopUuid = process.env.RECEIVING_FIXTURE_SHOP_UUID || randomUUID();
const actorUuid = randomUUID();

async function main() {
  dependencies("reflect-metadata");
  const envFile =
    process.env.SHOP_TEST_ENV_FILE ||
    resolve(root, "backend/service/sellgar.cart.service/code/.env");
  const gatewayEnv = process.argv.includes("--interactive")
    ? parseEnv(readFileSync(process.env.RECEIVING_GATEWAY_ENV_FILE, "utf8"))
    : null;
  const env = { ...parseEnv(readFileSync(envFile, "utf8")), ...process.env };
  if (gatewayEnv)
    for (const key of [
      "AMQP_HOSTNAME",
      "AMQP_PORT",
      "AMQP_USERNAME",
      "AMQP_PASSWORD",
    ]) {
      if (gatewayEnv[key] !== undefined) env[key] = gatewayEnv[key];
    }
  const { DataSource } = dependencies("typeorm");
  const { FulfillmentDatabaseOptions } = load(
    fulfillmentRoot,
    "database/fulfillment-database.options",
  );
  const options = FulfillmentDatabaseOptions.create({
    ...env,
    FULFILLMENT_DATABASE_SCHEMA: schema,
  });
  const control = new DataSource({ ...options, entities: [], migrations: [] });
  const database = new DataSource(options);
  const apps = [];
  const clients = [];
  const brokerOptions = {
    hostname: env.AMQP_HOSTNAME,
    port: Number(env.AMQP_PORT || 5672),
    username: env.AMQP_USERNAME,
    password: env.AMQP_PASSWORD,
  };
  let brokerResourcesCreated = false;
  let environmentPath;
  let schemaCreated = false;
  try {
    await control.initialize();
    await control.query(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    await database.initialize();
    await database.runMigrations();
    // Projection fixture only: no writes to Shop or shared dev receiving data.
    await database.query(
      "INSERT INTO shop_projection(uuid,name,source_version,synced_at) VALUES ($1,$2,1,now())",
      [shopUuid, "Изолированный магазин E2E"],
    );
    Object.assign(process.env, env, {
      FULFILLMENT_DATABASE_SCHEMA: schema,
      AMQP_FULFILLMENT_SRV_COMMAND_QUEUE: queue,
      AMQP_FULFILLMENT_SRV_EVENT_QUEUE: events,
      AMQP_SHOP_SRV_COMMAND_QUEUE: `${schema}.unused-shop`,
      AMQP_EVENTS_EXCHANGE: exchange,
      FULFILLMENT_BOOTSTRAP_ON_START: "false",
      FULFILLMENT_RECOVERY_INTERVAL_MS: "60000",
      PAGINATION_TOKEN_SECRET: `${schema}-pagination-secret`,
    });
    const setupBroker = await dependencies("amqplib").connect(brokerOptions);
    try {
      const channel = await setupBroker.createChannel();
      await channel.assertExchange(exchange, "topic", { durable: true });
      brokerResourcesCreated = true;
      await channel.close();
    } finally {
      await setupBroker.close();
    }
    dependencies("@nestjs/common").Logger.overrideLogger(["error"]);
    const fulfillment = await load(
      fulfillmentRoot,
      "bootstrap",
    ).createFulfillmentApplication();
    apps.push(fulfillment);
    await fulfillment.listen(0, "127.0.0.1");
    function client() {
      const { ClientProxyFactory, Transport } = dependencies(
        "@nestjs/microservices",
      );
      const connection = ClientProxyFactory.create({
        transport: Transport.RMQ,
        options: {
          urls: [brokerOptions],
          queue,
          queueOptions: { durable: true },
          persistent: true,
        },
      });
      clients.push(connection);
      return connection;
    }
    const AdminClient = load(
      adminRoot,
      "api/fulfillment_srv/v1/data/fulfillment-service.client",
    ).FulfillmentServiceClient;
    const adminModule = await adminDependencies("@nestjs/testing")
      .Test.createTestingModule({
        controllers: [
          load(
            adminRoot,
            "api/fulfillment_srv/v1/presentation/shop-settings.controller",
          ).ShopSettingsController,
          load(
            adminRoot,
            "api/fulfillment_srv/v1/presentation/pickup-point.controller",
          ).PickupPointController,
        ],
        providers: [
          { provide: AdminClient, useValue: new AdminClient(client()) },
        ],
      })
      .compile();
    const admin = adminModule.createNestApplication();
    apps.push(admin);
    // Adapter harness only; shared gateway authentication is never changed.
    admin.use((request, _response, next) => {
      request.user = { uuid: actorUuid };
      next();
    });
    admin.useGlobalPipes(
      new (adminDependencies("@nestjs/common").ValidationPipe)({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await admin.listen(0, "127.0.0.1");
    const adminUrl = `http://127.0.0.1:${admin.getHttpServer().address().port}/v1/fulfillment`;
    const ClientService = load(
      clientRoot,
      "api/fulfillment_srv/v1/application/receiving.service",
    ).ReceivingService;
    const ClientClient = load(
      clientRoot,
      "api/fulfillment_srv/v1/data/fulfillment-service.client",
    ).FulfillmentServiceClient;
    const config = new (clientDependencies("@nestjs/config").ConfigService)({
      STOREFRONT_SHOP_UUID: shopUuid,
    });
    const service = new ClientService(config, new ClientClient(client()));
    async function http(method, route, body) {
      const response = await fetch(adminUrl + route, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.equal(response.ok, true, `${method} ${route}: ${response.status}`);
      return response.json();
    }
    const point = await http("POST", "/pickup-points", {
      commandId: randomUUID(),
      name: "ПВЗ для сквозного теста",
      address: "Тестовый город, Тестовая улица, дом 1",
      instructions: "Тестовая точка. Не использовать для реальных заказов.",
    });
    assert.equal(Object.hasOwn(point, "enabled"), false);
    async function setScenario(scenario) {
      assert.ok(
        ["both", "courier-only", "no-points", "pickup-only", "none"].includes(
          scenario,
        ),
      );
      const methodSettings = await http(
        "GET",
        `/shops/${shopUuid}/method-settings?limit=100`,
      );
      const pointSettings = await http(
        "GET",
        `/shops/${shopUuid}/pickup-point-settings?limit=100`,
      );
      const desiredMethods =
        scenario === "none"
          ? []
          : scenario === "courier-only"
            ? ["courier"]
            : scenario === "pickup-only"
              ? ["pickup"]
              : ["pickup", "courier"];
      const enabledPoint = ["both", "pickup-only"].includes(scenario);
      const input = {
        commandId: randomUUID(),
        methods: methodSettings.items
          .filter(
            (item) =>
              Boolean(item.setting?.enabled) !==
              desiredMethods.includes(item.method.code),
          )
          .map((item) => ({
            methodCode: item.method.code,
            expectedVersion: item.setting?.version ?? "0",
            enabled: desiredMethods.includes(item.method.code),
          })),
        pickupPoints: pointSettings.items
          .filter((item) => Boolean(item.setting?.enabled) !== enabledPoint)
          .map((item) => ({
            pickupPointUuid: item.point.uuid,
            expectedVersion: item.setting?.version ?? "0",
            enabled: enabledPoint,
          })),
      };
      if (input.methods.length || input.pickupPoints.length)
        await http("PUT", `/shops/${shopUuid}/settings`, input);
      const methods = await service.methods({ limit: 100 });
      const points = await service.pickupPoints({ limit: 100 });
      assert.deepEqual(
        methods.items.map((method) => method.methodCode).sort(),
        desiredMethods.sort(),
      );
      assert.equal(
        points.items.length,
        desiredMethods.includes("pickup") && enabledPoint ? 1 : 0,
      );
      console.log(
        JSON.stringify({
          scenario,
          methods: methods.items.map((method) => method.methodCode),
          points: points.items.length,
        }),
      );
    }
    for (const scenario of [
      "none",
      "pickup-only",
      "courier-only",
      "no-points",
      "both",
    ])
      await setScenario(scenario);
    console.log(
      "PASS: Admin HTTP → RMQ → Fulfillment SQL → Client Gateway receiving adapter for five scenarios. Auth is outside this isolated adapter harness.",
    );
    if (process.argv.includes("--interactive")) {
      environmentPath = `/tmp/${schema}.env`;
      // Private launch file for the existing local HTTP gateway; not logged or committed.
      gatewayEnv.AMQP_FULFILLMENT_SRV_COMMAND_QUEUE = queue;
      gatewayEnv.STOREFRONT_SHOP_UUID = shopUuid;
      writeFileSync(
        environmentPath,
        Object.entries(gatewayEnv)
          .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
          .join("\n"),
        { mode: 0o600 },
      );
      console.log(
        JSON.stringify({
          ready: true,
          environmentPath,
          schema,
          shopUuid,
          pointUuid: point.uuid,
        }),
      );
      const input = createInterface({ input: process.stdin });
      for await (const line of input) {
        if (line.trim() === "exit") break;
        try {
          await setScenario(line.trim());
        } catch (error) {
          console.error(error.message);
        }
      }
    }
  } finally {
    for (const app of apps.reverse()) await app.close();
    for (const client of clients.reverse()) await client.close();
    try {
      if (brokerResourcesCreated) {
        const cleanupBroker =
          await dependencies("amqplib").connect(brokerOptions);
        try {
          const channel = await cleanupBroker.createChannel();
          for (const name of [
            queue,
            events,
            `${events}.dead`,
            `${schema}.unused-shop`,
          ])
            await channel.deleteQueue(name);
          await channel.deleteExchange(`${events}.dead.exchange`);
          await channel.deleteExchange(exchange);
          await channel.close();
        } finally {
          await cleanupBroker.close();
        }
      }
    } finally {
      if (database.isInitialized) await database.destroy();
      if (control.isInitialized) {
        if (schemaCreated)
          await control.query(`DROP SCHEMA "${schema}" CASCADE`);
        await control.destroy();
      }
      if (environmentPath) unlinkSync(environmentPath);
      process.stdin.pause();
    }
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
