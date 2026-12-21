#!/usr/bin/env node
// Isolated File -> broker -> Cart projection smoke. Does not read application .env files.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRequire } = require("node:module");
const { resolve, join } = require("node:path");
const { mkdtempSync, openSync, closeSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");

const workspace = resolve(__dirname, "../..");
const root = (name) =>
  join(workspace, `backend/service/sellgar.${name}.service/code`);
const local = (name) => createRequire(join(root(name), "package.json"));
local("cart")("reflect-metadata");
const load = (name, path) => local(name)(join(root(name), "dist", path));
const { DataSource } = local("cart")("typeorm");
const { ClientProxyFactory, Transport } = local("cart")(
  "@nestjs/microservices",
);
const { firstValueFrom, timeout } = local("cart")("rxjs");
const { connect } = local("cart")("amqplib");
const suffix = randomUUID().replaceAll("-", "");
const prefix = `cart.images.smoke.${suffix}`;
const logs = mkdtempSync(join(tmpdir(), "sellgar-images-smoke-"));
const base = {
  ...process.env,
  DATABASE_HOST: "127.0.0.1",
  DATABASE_PORT: "25432",
  DATABASE_USERNAME: "images_test",
  DATABASE_PASSWORD: "images_test",
  DATABASE_DATABASE_NAME: "images_test",
  AMQP_HOSTNAME: "127.0.0.1",
  AMQP_PORT: "35672",
  AMQP_USERNAME: "guest",
  AMQP_PASSWORD: "guest",
  AMQP_EVENTS_EXCHANGE: prefix,
  PORT: "0",
  NODE_ENV: "test",
  PAGINATION_TOKEN_SECRET: "images-smoke-pagination-key-at-least-32-bytes",
  AMQP_SERVICE_QUEUE: `${prefix}.file`,
  AMQP_FILE_SRV_COMMAND_QUEUE: `${prefix}.file`,
  AMQP_FILE_SRV_FILE_CREATE: "file_srv.file.create",
  AMQP_MEDIA_SRV_COMMAND_QUEUE: `${prefix}.media`,
  AMQP_CART_SRV_COMMAND_QUEUE: `${prefix}.cart`,
  AMQP_CART_SRV_EVENT_QUEUE: `${prefix}.cart.events`,
  AMQP_STORE_SRV_COMMAND_QUEUE: `${prefix}.store`,
  PRODUCT_COMMAND_QUEUE: `${prefix}.product`,
  AMQP_SHOP_SRV_COMMAND_QUEUE: `${prefix}.shop`,
  AMQP_IDENTITY_SRV_COMMAND_QUEUE: `${prefix}.identity`,
  CART_CURRENCY_CODE: "RUB",
  CART_BOOTSTRAP_ON_START: "false",
  OUTBOX_PUBLISH_INTERVAL_MS: "50",
  SOURCE_REQUEST_TIMEOUT_MS: "500",
};
const databases = [];
const processes = new Map();
const clients = [];
let broker, channel;

async function until(read, ready, message, limit = 20000) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    const result = await read();
    if (ready(result)) return result;
    await delay(100);
  }
  throw new Error(message);
}

async function database(name) {
  const schema = `images_${name}_${suffix}`;
  const Options = load(name, `database/${name}-database.options`)[
    `${name[0].toUpperCase()}${name.slice(1)}DatabaseOptions`
  ];
  const control = await new DataSource({
    ...Options.create(base),
    entities: [],
    migrations: [],
  }).initialize();
  try {
    await control.query(`CREATE SCHEMA "${schema}"`);
  } finally {
    await control.destroy();
  }
  const db = await new DataSource(
    Options.create({
      ...base,
      [`${name.toUpperCase()}_DATABASE_SCHEMA`]: schema,
    }),
  ).initialize();
  databases.push({ db, schema });
  await db.runMigrations();
  return { db, schema };
}

async function start(name, schema) {
  const path = join(logs, `${name}-${randomUUID()}.log`);
  const fd = openSync(path, "w", 0o600);
  const child = spawn(process.execPath, ["dist/main.js"], {
    cwd: root(name),
    env: { ...base, [`${name.toUpperCase()}_DATABASE_SCHEMA`]: schema },
    stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  processes.set(name, child);
  await until(
    async () => {
      const text = readFileSync(path, "utf8");
      if (child.exitCode !== null)
        throw new Error(`${name} exited: ${text.slice(-6000)}`);
      return text;
    },
    (text) =>
      text.includes(
        name === "cart"
          ? "Cart service started"
          : "Service has been started on port",
      ),
    `${name} did not start; logs: ${path}`,
  );
}

async function stop(name) {
  const child = processes.get(name);
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((done) => child.once("exit", done));
  child.kill("SIGTERM");
  await Promise.race([exited, delay(8000)]);
  if (child.exitCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
  processes.delete(name);
}

function client(name) {
  const value = ClientProxyFactory.create({
    transport: Transport.RMQ,
    options: {
      urls: ["amqp://guest:guest@127.0.0.1:35672"],
      queue: `${prefix}.${name}`,
      queueOptions: { durable: true },
    },
  });
  clients.push(value);
  return (cmd, data) =>
    firstValueFrom(value.send({ cmd }, data).pipe(timeout(5000)));
}

async function publish(kind, payload) {
  const event = {
    eventUuid: randomUUID(),
    producer:
      kind === "product"
        ? "product_srv"
        : kind === "shop"
          ? "shop_srv"
          : "store_srv",
    schemaVersion: 3,
    aggregateType: kind,
    aggregateUuid: payload.uuid,
    aggregateVersion: payload.version,
    eventType:
      kind === "store_product" ? "store.product.created" : `${kind}.created`,
    occurredAt: new Date().toISOString(),
    payload,
  };
  channel.publish(
    prefix,
    event.eventType,
    Buffer.from(JSON.stringify({ pattern: event.eventType, data: event })),
    { persistent: true },
  );
  await channel.waitForConfirms();
}

async function main() {
  try {
    const file = await database("file");
    const cart = await database("cart");
    broker = await connect("amqp://guest:guest@127.0.0.1:35672");
    channel = await broker.createConfirmChannel();
    await channel.assertExchange(prefix, "topic", { durable: true });
    await start("cart", cart.schema);
    await start("file", file.schema);
    const fileRpc = client("file"),
      cartRpc = client("cart");
    const first = await fileRpc("file.create", {
      name: "first.webp",
      storageKey: randomUUID(),
      mime: "image/webp",
      size: 12,
      status: "pending",
    });
    await fileRpc("file.completeUpload", { uuid: first.uuid });
    await until(
      () =>
        cart.db.query(
          "SELECT status,source_version FROM image_snapshot WHERE uuid=$1",
          [first.uuid],
        ),
      (rows) => rows[0]?.status === "ready" && rows[0].source_version === 2,
      "File readiness did not reach Cart",
    );

    // A durable queue retains events while the consumer process is stopped.
    await stop("cart");
    const second = await fileRpc("file.create", {
      name: "second.webp",
      storageKey: randomUUID(),
      mime: "image/webp",
      size: 12,
    });
    await until(
      () =>
        file.db.query("SELECT status FROM outbox_event WHERE aggregate_id=$1", [
          second.uuid,
        ]),
      (rows) => rows[0]?.status === "published",
      "File outbox did not publish",
    );
    assert.deepEqual(
      await cart.db.query("SELECT uuid FROM image_snapshot WHERE uuid=$1", [
        second.uuid,
      ]),
      [],
    );
    await start("cart", cart.schema);
    await until(
      () =>
        cart.db.query("SELECT uuid FROM image_snapshot WHERE uuid=$1", [
          second.uuid,
        ]),
      (rows) => rows.length === 1,
      "Cart did not consume retained event after restart",
    );

    const productUuid = randomUUID(),
      variantUuid = randomUUID(),
      shopUuid = randomUUID();
    const product = {
      uuid: productUuid,
      version: 1,
      name: "Product",
      status: "active",
      variants: [
        {
          uuid: variantUuid,
          name: "Variant",
          status: "active",
          images: [
            { imageUuid: first.uuid, sortOrder: 0 },
            { imageUuid: second.uuid, sortOrder: 1 },
          ],
        },
      ],
    };
    await publish("product", product);
    await publish("shop", { uuid: shopUuid, version: 1, name: "Shop" });
    await until(
      () =>
        cart.db.query(
          "SELECT image_uuid FROM variant_image_snapshot WHERE variant_uuid=$1",
          [variantUuid],
        ),
      (rows) => rows.length === 2,
      "Complete variant/Image relation not projected",
    );
    const storeUuid = randomUUID(),
      offerUuid = randomUUID(),
      recordUuid = randomUUID();
    await publish("store_product", {
      uuid: storeUuid,
      shopUuid,
      productUuid,
      version: 1,
      status: "active",
      showing: true,
      offers: [
        {
          uuid: offerUuid,
          storeProductUuid: storeUuid,
          productUuid,
          variantUuid,
          status: "active",
          showing: true,
          records: [
            {
              uuid: recordUuid,
              offerUuid,
              article: "TEST",
              clarifications: [],
              currentPrice: {
                uuid: randomUUID(),
                recordUuid,
                value: "10.00",
                currencyCode: "RUB",
              },
              inventory: {
                uuid: randomUUID(),
                recordUuid,
                version: 1,
                quantity: 10,
                reserved: 0,
              },
            },
          ],
        },
      ],
    });
    await until(
      () =>
        cart.db.query(
          "SELECT uuid FROM accounting_record_snapshot WHERE uuid=$1",
          [recordUuid],
        ),
      (rows) => rows.length === 1,
      "Store projection missing",
    );
    const ownerUuid = randomUUID(),
      cartUuid = randomUUID();
    await cart.db.query(
      "INSERT INTO customer_account_snapshot(uuid,source_version,status) VALUES($1,1,'active')",
      [ownerUuid],
    );
    await cart.db.query(
      "INSERT INTO carts(uuid,owner_uuid,shop_uuid,version) VALUES($1,$2,$3,1)",
      [cartUuid, ownerUuid, shopUuid],
    );
    await cart.db.query(
      "INSERT INTO cart_items(cart_uuid,record_uuid,quantity,version) VALUES($1,$2,1,1)",
      [cartUuid, recordUuid],
    );
    const scope = { ownerUuid, shopUuid };
    assert.deepEqual((await cartRpc("cart.get", scope)).items[0].image, {
      uuid: first.uuid,
      fileName: "first.webp",
    });
    const selection = {
      ...scope,
      cartUuid,
      items: [{ recordUuid, quantity: 1, expectedItemVersion: "1" }],
    };
    const preview = await cartRpc("cart.checkout.preview", selection);
    assert.equal(preview.items[0].imagePath, `/images/${first.uuid}`);
    const { OrderSnapshotFactory } = load(
      "order",
      "order/service/order-snapshot.factory",
    );
    const frozen = await new OrderSnapshotFactory().create(
      { ...selection, commandId: randomUUID() },
      preview,
    );

    const { FileRepository } = load(
      "file",
      "api/v1/file/repository/file.repository",
    );
    const { OutboxWriter } = local("file")("@sellgar/outbox");
    const { CursorPagination } = local("file")("@sellgar/pagination");
    const { FILE_OUTBOX_OPTIONS } = load(
      "file",
      "integration/outbox/file-outbox.options",
    );
    const repository = new FileRepository(
      file.db,
      new CursorPagination(base.PAGINATION_TOKEN_SECRET),
      new OutboxWriter(FILE_OUTBOX_OPTIONS),
    );
    await repository.updateUploadState(first.uuid, { status: "deleted" });
    await until(
      () =>
        cart.db.query("SELECT status FROM image_snapshot WHERE uuid=$1", [
          first.uuid,
        ]),
      (rows) => rows[0]?.status === "deleted",
      "Tombstone did not reach Cart",
    );
    assert.equal(
      (await cartRpc("cart.get", scope)).items[0].image.uuid,
      second.uuid,
    );
    assert.equal(frozen.items[0].imagePath, `/images/${first.uuid}`);
    assert.equal(
      (
        await cart.db.query(
          "SELECT source_version FROM product_snapshot WHERE uuid=$1",
          [productUuid],
        )
      )[0].source_version,
      1,
    );

    // Re-delivery of the exact envelope does not reapply the Image or emit another Cart notice.
    const [source] = await file.db.query(
      "SELECT * FROM outbox_event WHERE aggregate_id=$1 ORDER BY aggregate_version DESC LIMIT 1",
      [first.uuid],
    );
    const envelope = {
      eventUuid: source.uuid,
      producer: "file_srv",
      schemaVersion: 1,
      aggregateType: "file",
      aggregateUuid: first.uuid,
      aggregateVersion: source.aggregate_version,
      eventType: source.event_type,
      occurredAt: source.occurred_at.toISOString(),
      payload: source.payload,
    };
    for (let i = 0; i < 2; i++)
      channel.publish(
        prefix,
        source.event_type,
        Buffer.from(
          JSON.stringify({ pattern: source.event_type, data: envelope }),
        ),
        { persistent: true },
      );
    await channel.waitForConfirms();
    await delay(300);
    assert.equal(
      (
        await cart.db.query(
          "SELECT count(*)::int count FROM inbox_event WHERE event_uuid=$1",
          [source.uuid],
        )
      )[0].count,
      1,
    );
    assert.equal(
      (
        await cart.db.query(
          "SELECT count(*)::int count FROM outbox_event WHERE aggregate_type='cart_projection_file' AND aggregate_uuid=$1 AND aggregate_version=$2",
          [first.uuid, source.aggregate_version],
        )
      )[0].count,
      1,
    );

    // Committed data/outbox survive loss of the publisher process.
    await stop("file");
    const retained = await repository.create({
      name: "retained.webp",
      storageKey: randomUUID(),
      mime: "image/webp",
      size: 12,
    });
    assert.equal(
      (
        await file.db.query(
          "SELECT status FROM outbox_event WHERE aggregate_id=$1",
          [retained.uuid],
        )
      )[0].status,
      "pending",
    );
    await start("file", file.schema);
    await until(
      () =>
        cart.db.query("SELECT uuid FROM image_snapshot WHERE uuid=$1", [
          retained.uuid,
        ]),
      (rows) => rows.length === 1,
      "File outbox did not resume after restart",
    );
    console.log(
      "PASS File transactional outbox -> RabbitMQ -> Cart inbox/Image/FK relations -> Cart preview -> frozen Order snapshot; duplicate delivery and both process restarts",
    );
  } finally {
    await Promise.all(clients.map((value) => value.close()));
    await Promise.all([...processes.keys()].map(stop));
    if (channel) {
      for (const suffix of [
        "file",
        "file.events",
        "cart",
        "cart.events",
        "cart.events.dead",
        "identity",
        "product",
        "shop",
        "store",
        "media",
      ])
        await channel.deleteQueue(`${prefix}.${suffix}`).catch(() => {});
      await channel
        .deleteExchange(`${prefix}.cart.events.dead.exchange`)
        .catch(() => {});
      await channel.deleteExchange(prefix).catch(() => {});
      await channel.close().catch(() => {});
    }
    await broker?.close().catch(() => {});
    for (const { db, schema } of databases.reverse()) {
      await db.query(`DROP SCHEMA "${schema}" CASCADE`);
      await db.destroy();
    }
  }
}
main().catch((error) => {
  console.error(error);
  console.error(`Logs: ${logs}`);
  process.exitCode = 1;
});
