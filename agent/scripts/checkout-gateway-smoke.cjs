// The caller owns random database schemas, broker queues and application cleanup.
// Identity is a bounded session fixture; Cart, Order, Store and Payment are real services.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');

module.exports = async function checkoutGatewaySmoke(context) {
  const { workspace, cartEnv, queues, apps, cartCall, orderCall, paymentCall, processor, managementProcessor, shopUuid, records, until } = context;
  const gatewayRoot = resolve(workspace, 'backend/gateway/sellgar.client.gateway/code');
  const local = createRequire(resolve(gatewayRoot, 'package.json'));
  const load = path => local(resolve(gatewayRoot, 'dist', path));
  const { Test } = local('@nestjs/testing');
  const { ConfigModule } = local('@nestjs/config');
  const { ValidationPipe, Logger } = local('@nestjs/common');
  const { of } = local('rxjs');
  Logger.overrideLogger(['warn', 'error']);
  let scope = { ownerUuid: randomUUID(), shopUuid };
  const sessionUuid = randomUUID();
  const expiresAt = new Date(Date.now() + 3600000).toISOString();
  const secret = 'isolated-checkout-session';
  const config = {
    ...cartEnv,
    AMQP_CART_SRV_COMMAND_QUEUE: queues.cart,
    AMQP_ORDER_SRV_COMMAND_QUEUE: queues.order,
    AMQP_EVENTS_EXCHANGE: context.exchange,
    STOREFRONT_SHOP_UUID: shopUuid,
    AUTH_COOKIE: 'client.sid', AUTH_COOKIE_SECURE: false,
    SOCKET_TICKET_SECRET: 'isolated-checkout-smoke-thirty-two-characters', SOCKET_TICKET_AUDIENCE: 'realtime',
  };
  // ConfigService gives process.env priority over load factories; keep both pointed at private queues.
  Object.assign(process.env, config);
  const module = await Test.createTestingModule({ imports: [
    ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => config] }),
    load('api/order_srv/v1/api.module').ApiOrderV1Module,
    load('api/cart_srv/v1/api.module').ApiCartV1Module,
  ] }).overrideProvider(load('api/identity_srv/v1/identity.gateway').IDENTITY_COMMAND_SERVICE).useValue({
    send: ({ cmd }) => of(cmd === 'identity.session.verify'
      ? { data: { status: 'active', userId: null, ownerUuid: scope.ownerUuid, sessionId: sessionUuid, expiresAt } }
      : { uuid: sessionUuid, userId: null, ownerUuid: scope.ownerUuid, expiresAt, sessionSecret: secret }),
  }).compile();
  const app = module.createNestApplication();
  apps.push(app);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new (load('common/exceptions/all-exception.filter').AllExceptionsFilter)());
  app.enableCors({ origin: ['http://localhost:3100', 'http://localhost:3101'], credentials: true });
  const browser = process.argv.includes('--browser') || process.argv.includes('--admin-browser');
  const browserPort = process.argv.includes('--admin-browser') ? 4033 : 4031;
  await app.listen(browser ? browserPort : 0, '127.0.0.1');
  const base = await app.getUrl();
  async function http(path, body, session = true) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', 'user-agent': 'Isolated checkout browser', 'x-device-id': 'checkout-smoke',
        ...(session ? { cookie: `client.sid=${secret}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const value = await response.json();
    assert.equal(response.ok, true, `HTTP ${path} returned ${response.status}`);
    assert.equal(response.headers.get('cache-control'), path.startsWith('/v1/orders') || path.startsWith('/v1/order-links') ? 'no-store' : null);
    return value;
  }
  for (const recordUuid of records) await cartCall('cart.item.add', { ...scope, recordUuid, quantity: 1, idempotencyKey: randomUUID() });
  const cart = await http('/v1/cart');
  const selected = cart.items.find(item => item.recordUuid === records[0]);
  assert.ok(selected);
  const selection = { commandId: randomUUID(), cartUuid: cart.uuid, items: [{ recordUuid: selected.recordUuid, quantity: selected.quantity, expectedItemVersion: selected.version }] };
  const draft = await http('/v1/orders/drafts', selection);
  assert.match(draft.externalUuid, /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$/);
  assert.equal(draft.uuid, undefined);
  assert.equal((await http('/v1/orders/drafts', selection)).externalUuid, draft.externalUuid);
  assert.equal(draft.snapshot.ownerUuid, undefined);
  assert.equal(draft.snapshot.items[0].expectedItemVersion, undefined);
  const confirmed = await http(`/v1/orders/${draft.externalUuid}/confirm`, { commandId: randomUUID(), email: 'checkout@example.org', phone: '+7 (999) 123-45-67' });
  assert.equal('phone' in confirmed.order, false);
  assert.equal('email' in confirmed.order, false);
  await processor.runOnce(); await processor.runOnce();
  await until(() => cartCall('cart.get', scope), value => value.items.length === 1);
  const link = { externalUuid: draft.externalUuid, accessToken: confirmed.accessToken };
  const linked = await http('/v1/order-links/resolve', link, false);
  assert.equal(linked.status, 'ready');
  assert.equal('phone' in linked, false);
  assert.equal('email' in linked, false);
  const paymentCommand = { ...link, commandId: randomUUID(), expectedVersion: linked.version };
  const paying = await http('/v1/order-links/pay', paymentCommand, false);
  assert.equal(paying.status, 'processing');
  assert.equal((await http('/v1/order-links/pay', paymentCommand, false)).paymentUuid, paying.paymentUuid);
  const paymentStartedAt = Date.now();
  await processor.runOnce();
  await until(() => orderCall('order.getByExternalUuid', { ...scope, externalUuid: draft.externalUuid }), value => value.status === 'paid');
  assert.ok(Date.now() - paymentStartedAt >= 9000, 'Test payment succeeded before its delay');
  assert.equal((await http('/v1/order-links/resolve', link, false)).status, 'paid');
  console.log('PASS: public HTTP → actual Cart/Order/Store/test Payment; personal link without session; immutable selected draft; idempotent payment; automatic paid result after ten seconds');
  if (!browser) return;

  // A fresh, isolated basket for manual browser verification. No public application data is touched.
  scope = { ownerUuid: randomUUID(), shopUuid };
  for (const recordUuid of records) await cartCall('cart.item.add', { ...scope, recordUuid, quantity: 1, idempotencyKey: randomUUID() });
  let running = false;
  const worker = setInterval(async () => {
    if (running) return;
    running = true;
    try { await processor.runOnce(); await managementProcessor.runOnce(); } catch { console.error('Isolated checkout worker failed'); }
    finally { running = false; }
  }, 250);
  console.log(`READY: isolated checkout BFF on http://127.0.0.1:${browserPort}; Admin BFF on http://127.0.0.1:4032; stdin: succeed / fail / stop`);
  const input = createInterface({ input: process.stdin });
  try {
    await new Promise(done => {
      process.once('SIGINT', done);
      input.on('line', async line => {
        const action = line.trim();
        if (action === 'stop') return done();
        if (!['succeed', 'fail'].includes(action)) return;
        try {
          const [order] = await context.orderDb.query("SELECT uuid,payment_uuid FROM orders WHERE owner_uuid=$1 AND status='processing' ORDER BY created_at DESC LIMIT 1", [scope.ownerUuid]);
          if (!order?.payment_uuid) return console.log('No processing test payment');
          await paymentCall('payment.test.result', { commandId: randomUUID(), orderUuid: order.uuid, paymentUuid: order.payment_uuid, outcome: action === 'succeed' ? 'succeeded' : 'failed' });
          console.log('Internal test result submitted');
        } catch { console.log('Test payment is not ready; retry shortly'); }
      });
    });
  } finally {
    clearInterval(worker); input.close();
    while (running) await new Promise(done => setTimeout(done, 10));
  }
};
