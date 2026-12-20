#!/usr/bin/env node

// Real HTTP/RMQ/SQL contracts of the current checkouts. All persistent resources are private to this run.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { parseEnv } = require("node:util");

const workspace = resolve(__dirname, "../..");
const directories = {
  shop: resolve(workspace, "backend/service/sellgar.shop.service/code"),
  fulfillment: resolve(
    workspace,
    "backend/service/sellgar.fulfillment.service/code",
  ),
  gateway: resolve(workspace, "backend/gateway/sellgar.admin.gateway/code"),
};
const local = (name) =>
  createRequire(resolve(directories[name], "package.json"));
const load = (name, file) =>
  local(name)(resolve(directories[name], "dist", file));
const suffix = randomUUID().replace(/-/g, "");
const exchange = `shop.identity.smoke.${suffix}`;
const queues = {
  shop: `${exchange}.shop`,
  fulfillment: `${exchange}.fulfillment`,
  events: `${exchange}.events`,
};

async function until(read, predicate, label) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const result = await read();
    if (predicate(result)) return result;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error(`Timed out: ${label}`);
}

async function main() {
  local("shop")("reflect-metadata");
  const envFile =
    process.env.SHOP_TEST_ENV_FILE ||
    resolve(workspace, "backend/service/sellgar.cart.service/code/.env");
  const env = { ...parseEnv(readFileSync(envFile, "utf8")), ...process.env };
  const previousEnv = { ...process.env };
  const databases = [];
  const apps = [];
  const clients = [];
  const relays = [];
  let broker;
  let channel;
  try {
    async function database(name, options) {
      const { DataSource } = local(name)("typeorm");
      const schema = `${name}_identity_smoke_${suffix}`;
      const control = await new DataSource({
        ...options,
        entities: [],
        migrations: [],
        installExtensions: false,
      }).initialize();
      let db;
      try {
        await control.query(`CREATE SCHEMA "${schema}"`);
        db = new DataSource({
          ...options,
          schema,
          installExtensions: false,
          extra: { options: `-c search_path=${schema},public` },
        });
        databases.push({ control, db, schema });
        await db.initialize();
        await db.runMigrations();
      } catch (error) {
        if (!databases.some((entry) => entry.control === control))
          await control.destroy();
        throw error;
      }
      return { db, schema };
    }
    const shop = await database(
      "shop",
      load("shop", "database/database.options").databaseOptions(env),
    );
    const fulfillment = await database(
      "fulfillment",
      load(
        "fulfillment",
        "database/fulfillment-database.options",
      ).FulfillmentDatabaseOptions.create(env),
    );
    const brokerOptions = {
      hostname: env.AMQP_HOSTNAME,
      port: Number(env.AMQP_PORT || 5672),
      username: env.AMQP_USERNAME,
      password: env.AMQP_PASSWORD,
    };
    broker = await local("shop")("amqplib").connect(brokerOptions);
    channel = await broker.createChannel();
    await channel.assertExchange(exchange, "topic", { durable: true });

    function client(name, queue, events = false) {
      const { ClientProxyFactory, Transport } = local(name)(
        "@nestjs/microservices",
      );
      const result = ClientProxyFactory.create({
        transport: Transport.RMQ,
        options: {
          urls: [brokerOptions],
          queue: events ? "" : queue,
          queueOptions: events
            ? { durable: false, autoDelete: true }
            : { durable: true },
          persistent: true,
          ...(events
            ? { exchange, exchangeType: "topic", wildcards: true }
            : {}),
        },
      });
      clients.push(result);
      return result;
    }
    const shopCommon = local("shop")("@nestjs/common");
    shopCommon.Logger.overrideLogger(["error"]);
    const outbox = local("shop")("@sellgar/outbox");
    const repository = new (load(
      "shop",
      "shop/repository/shop.repository",
    ).ShopRepository)(
      shop.db,
      new (load(
        "shop",
        "integration/outbox/shop-outbox.service",
      ).ShopOutboxService)(
        new outbox.OutboxWriter({
          producer: "shop_srv",
          eventClientToken: "unused",
        }),
      ),
      new (local("shop")("@sellgar/pagination").CursorPagination)(
        "identity-smoke-pagination-key-at-least-32-bytes",
      ),
    );
    const ShopService = load("shop", "shop/service/shop.service").ShopService;
    const ShopCommandMapper = load(
      "shop",
      "shop/controller/mapper/shop-command.mapper",
    ).ShopCommandMapper;
    const shopModule = await local("shop")("@nestjs/testing")
      .Test.createTestingModule({
        controllers: [
          load("shop", "shop/controller/shop.controller").ShopController,
        ],
        providers: [
          { provide: ShopService, useValue: new ShopService(repository) },
          ShopCommandMapper,
        ],
      })
      .compile();
    const shopApp = shopModule.createNestMicroservice({
      transport: local("shop")("@nestjs/microservices").Transport.RMQ,
      options: {
        urls: [brokerOptions],
        queue: queues.shop,
        queueOptions: { durable: true },
      },
    });
    apps.push(shopApp);
    shopApp.useGlobalPipes(
      new shopCommon.ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    shopApp.useGlobalFilters(
      new (load(
        "shop",
        "common/rpc-http-exception.filter",
      ).RpcHttpExceptionFilter)(),
    );
    await shopApp.listen();

    Object.assign(process.env, env, {
      FULFILLMENT_DATABASE_SCHEMA: fulfillment.schema,
      AMQP_SHOP_SRV_COMMAND_QUEUE: queues.shop,
      AMQP_FULFILLMENT_SRV_COMMAND_QUEUE: queues.fulfillment,
      AMQP_FULFILLMENT_SRV_EVENT_QUEUE: queues.events,
      AMQP_EVENTS_EXCHANGE: exchange,
      PAGINATION_TOKEN_SECRET:
        "identity-smoke-pagination-key-at-least-32-bytes",
      FULFILLMENT_BOOTSTRAP_ON_START: "true",
      FULFILLMENT_RECOVERY_INTERVAL_MS: "100",
      OUTBOX_PUBLISH_INTERVAL_MS: "50",
    });
    local("fulfillment")("@nestjs/common").Logger.overrideLogger(["error"]);
    const fulfillmentApp = await load(
      "fulfillment",
      "bootstrap",
    ).createFulfillmentApplication();
    apps.push(fulfillmentApp);
    await fulfillmentApp.listen(0, "127.0.0.1");
    const healthUrl = `http://127.0.0.1:${fulfillmentApp.getHttpServer().address().port}/health`;
    await until(
      async () => (await fetch(healthUrl)).status,
      (status) => status === 200,
      "Fulfillment health",
    );

    const GatewayShopService = load(
      "gateway",
      "api/shop_srv/v1/shop/application/shop.service",
    ).ShopService;
    const GatewayShopClient = load(
      "gateway",
      "api/shop_srv/v1/shared/shop-service.client",
    ).ShopServiceClient;
    local("gateway")("@nestjs/common").Logger.overrideLogger([]);
    const actorUuid = randomUUID();
    const FulfillmentClient = load(
      "gateway",
      "api/fulfillment_srv/v1/data/fulfillment-service.client",
    ).FulfillmentServiceClient;
    const gatewayModule = await local("gateway")("@nestjs/testing")
      .Test.createTestingModule({
        controllers: [
          load("gateway", "api/shop_srv/v1/shop/presentation/shop.controller")
            .ShopController,
          load(
            "gateway",
            "api/fulfillment_srv/v1/presentation/catalog.controller",
          ).CatalogController,
          load(
            "gateway",
            "api/fulfillment_srv/v1/presentation/pickup-point.controller",
          ).PickupPointController,
          load(
            "gateway",
            "api/fulfillment_srv/v1/presentation/shop-settings.controller",
          ).ShopSettingsController,
          load(
            "gateway",
            "api/fulfillment_srv/v1/presentation/shop-summary.controller",
          ).ShopSummaryController,
        ],
        providers: [
          {
            provide: FulfillmentClient,
            useValue: new FulfillmentClient(
              client("gateway", queues.fulfillment),
            ),
          },
          {
            provide: GatewayShopService,
            useValue: new GatewayShopService(
              new GatewayShopClient(client("gateway", queues.shop)),
            ),
          },
        ],
      })
      .compile();
    // Isolated adapter harness: existing session/auth is outside this address contract check.
    const gateway = gatewayModule.createNestApplication();
    apps.push(gateway);
    gateway.use((request, _response, next) => {
      request.user = { uuid: actorUuid };
      next();
    });
    gateway.useGlobalPipes(
      new (local("gateway")("@nestjs/common").ValidationPipe)({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    gateway.useGlobalFilters(
      new (load(
        "gateway",
        "common/exceptions/all-exception.filter",
      ).AllExceptionsFilter)(),
    );
    await gateway.listen(0, "127.0.0.1");
    const gatewayUrl = `http://127.0.0.1:${gateway.getHttpServer().address().port}`;
    const baseUrl = `${gatewayUrl}/v2/shops`;
    async function http(method, path, body, expected = 200, prefix = baseUrl) {
      const response = await fetch(prefix + path, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const result = await response.json();
      assert.equal(
        response.status,
        expected,
        `Unexpected HTTP status: ${response.status}`,
      );
      return result;
    }
    const { firstValueFrom, timeout } = local("fulfillment")("rxjs");
    const commands = client("fulfillment", queues.fulfillment);
    const rpc = (cmd, input) =>
      firstValueFrom(commands.send({ cmd }, input).pipe(timeout(10000)));
    const relay = new outbox.OutboxRelayService(
      client("shop", "", true),
      {
        producer: "shop_srv",
        eventClientToken: "unused",
        publishIntervalMs: 50,
      },
      new outbox.OutboxRepository(shop.db),
    );
    relays.push(relay);
    relay.onModuleInit();

    let saved = await http(
      "POST",
      "",
      {
        name: "Проверка адресов",
        addresses: [
          { type: "pickup", address: "Первый адрес" },
          { type: "pickup", address: "Второй адрес" },
        ],
      },
      201,
    );
    const shopUuid = saved.uuid;
    const [a, b] = saved.addresses;
    async function projected(version) {
      return until(
        () =>
          fulfillment.db.query(
            "SELECT source_version FROM shop_projection WHERE uuid=$1",
            [shopUuid],
          ),
        (rows) => rows[0]?.source_version === String(version),
        "Shop event projection",
      );
    }
    await projected(saved.version);
    const fulfillmentHttp = (method, path, body, expected) =>
      http(method, path, body, expected, `${gatewayUrl}/v1/fulfillment`);
    const pointCommandId = randomUUID();
    const pointInput = {
      commandId: pointCommandId,
      name: "Общий ПВЗ",
      address: "Собственный адрес ПВЗ",
      enabled: true,
    };
    const point = await fulfillmentHttp(
      "POST",
      "/pickup-points",
      pointInput,
      201,
    );
    const replay = await fulfillmentHttp(
      "POST",
      "/pickup-points",
      { ...pointInput, commandId: pointCommandId.toUpperCase() },
      201,
    );
    assert.equal(replay.uuid, point.uuid);
    const method = await fulfillmentHttp(
      "POST",
      "/methods",
      {
        commandId: randomUUID(),
        name: "Выдача по договорённости",
        enabled: true,
      },
      201,
    );
    const secondShop = await http(
      "POST",
      "",
      { name: "Второй магазин", addresses: [] },
      201,
    );
    await until(
      () =>
        fulfillment.db.query("SELECT uuid FROM shop_projection WHERE uuid=$1", [
          secondShop.uuid,
        ]),
      (rows) => rows.length === 1,
      "Second shop projection",
    );
    for (const id of [shopUuid, secondShop.uuid]) {
      const input = {
        commandId: randomUUID(),
        methods:
          id === shopUuid
            ? [{ methodCode: method.code, expectedVersion: "0", enabled: true }]
            : [],
        pickupPoints: [
          { pickupPointUuid: point.uuid, expectedVersion: "0", enabled: true },
        ],
      };
      const savedSettings = await fulfillmentHttp(
        "PUT",
        `/shops/${id}/settings`,
        input,
      );
      assert.equal(savedSettings.pickupPoints[0].pickupPointUuid, point.uuid);
      assert.deepEqual(
        await fulfillmentHttp("PUT", `/shops/${id}/settings`, input),
        savedSettings,
      );
      assert.equal(
        (
          await rpc("fulfillment.pickupPoint.available", {
            shopUuid: id,
            limit: 50,
          })
        ).items[0].uuid,
        point.uuid,
      );
    }
    const summaries = await fulfillmentHttp(
      "GET",
      `/shop-summaries?shopUuids=${shopUuid},${secondShop.uuid}`,
    );
    assert.equal(summaries.length, 2);
    assert.ok(
      summaries.every((summary) => summary.ready && summary.pointCount === 1),
    );
    const pointPage = await fulfillmentHttp("GET", "/pickup-points?limit=10");
    assert.equal(pointPage.items[0].address, "Собственный адрес ПВЗ");
    assert.equal(
      (await fulfillmentHttp("GET", "/methods?limit=10")).items.length,
      3,
    );
    const settings = await fulfillmentHttp(
      "GET",
      `/shops/${shopUuid}/pickup-point-settings?limit=10`,
    );
    assert.equal(settings.items[0].point.uuid, point.uuid);
    assert.equal(settings.items[0].setting.enabled, true);
    const options = await rpc("fulfillment.receivingOptions.get", {
      shopUuid,
      limit: 50,
    });
    assert.equal(options.items[0].name, method.name);
    await fulfillmentHttp("GET", "/carriers", undefined, 404);
    await fulfillmentHttp(
      "GET",
      `/shops/${shopUuid}/addresses`,
      undefined,
      404,
    );

    saved = await http("PATCH", `/${shopUuid}`, {
      version: saved.version,
      addresses: [
        { ...b, comment: "Сохранён второй" },
        { ...a, address: "Изменённый первый адрес" },
        { type: "pickup", address: "Новый адрес" },
      ],
    });
    assert.deepEqual(
      saved.addresses.slice(0, 2).map((address) => address.uuid),
      [b.uuid, a.uuid],
    );
    await projected(saved.version);
    const available = await rpc("fulfillment.pickupPoint.available", {
      shopUuid,
      limit: 50,
    });
    assert.equal(available.items[0].uuid, point.uuid);
    assert.equal(available.items[0].address, "Собственный адрес ПВЗ");
    const beforeRejected = saved;
    await http(
      "PATCH",
      `/${shopUuid}`,
      { version: saved.version, addresses: [{ ...a, uuid: randomUUID() }] },
      400,
    );
    assert.deepEqual(await http("GET", `/${shopUuid}`), beforeRejected);

    saved = await http("PATCH", `/${shopUuid}`, {
      version: saved.version,
      addresses: [{ ...b, comment: null }],
    });
    await projected(saved.version);
    assert.equal(
      (await rpc("fulfillment.pickupPoint.available", { shopUuid, limit: 50 }))
        .items[0].address,
      "Собственный адрес ПВЗ",
    );
    await fulfillmentHttp(
      "PUT",
      `/shops/${shopUuid}/pickup-points/${point.uuid}`,
      { commandId: randomUUID(), expectedVersion: "1", enabled: false },
    );
    assert.equal(
      (await rpc("fulfillment.pickupPoint.available", { shopUuid, limit: 50 }))
        .items.length,
      0,
    );
    assert.equal(
      (
        await rpc("fulfillment.pickupPoint.available", {
          shopUuid: secondShop.uuid,
          limit: 50,
        })
      ).items.length,
      1,
    );
    const [tables] = await fulfillment.db.query(
      "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname=current_schema() AND tablename IN ('carrier','shop_carrier','carrier_pickup_point','shop_address_projection')",
    );
    assert.equal(tables.count, 0);
    assert.equal(
      (
        await fulfillment.db.query(
          "SELECT count(*)::int AS count FROM inbox_event WHERE status='parked'",
        )
      )[0].count,
      0,
    );
    await until(
      () =>
        shop.db.query(
          "SELECT count(*)::int AS count FROM outbox_event WHERE status <> 'published'",
        ),
      (rows) => rows[0].count === 0,
      "Outbox drain",
    );
    console.log(
      "PASS: atomic selection save/replay HTTP/RMQ; independent receiving catalogs; freely created method; shared point at two shops; isolated assignment disable; Shop address changes do not affect points; removed carrier routes/tables; Shop outbox → RMQ projection.",
    );
  } finally {
    for (const relay of relays.reverse()) await relay.onModuleDestroy();
    for (const app of apps.reverse()) await app.close();
    for (const connection of clients.reverse()) await connection.close();
    if (channel) {
      for (const queue of [...Object.values(queues), `${queues.events}.dead`])
        await channel.deleteQueue(queue);
      await channel.deleteExchange(`${queues.events}.dead.exchange`);
      await channel.deleteExchange(exchange);
      await channel.close();
    }
    if (broker) await broker.close();
    for (const { control, db, schema } of databases.reverse()) {
      if (db.isInitialized) await db.destroy();
      await control.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await control.destroy();
    }
    for (const key of Object.keys(process.env))
      if (!(key in previousEnv)) delete process.env[key];
    Object.assign(process.env, previousEnv);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
