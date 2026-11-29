// Real Admin HTTP → Order/Store/Payment, restricted to the caller's random schemas.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { writeFileSync } = require('node:fs');

module.exports = async function orderManagementGatewaySmoke(context) {
  const { cartCall, orderCall, paymentCall, processor, managementProcessor, shopUuid, records, until, storeDb } = context;
  const browser = process.argv.includes('--browser') || process.argv.includes('--admin-browser');
  const admin = await require('./order-admin-http-fixture.cjs')(context, { port: browser ? 4032 : 0 });
  async function http(path, body, expected = body ? 201 : 200) {
    const response = await admin.http(path, body);
    assert.equal(response.status, expected, `${path}: ${JSON.stringify(response.body)}`);
    return response.body;
  }
  const detail = uuid => http(`/v1/orders/${uuid}`);
  async function settled(uuid) {
    return until(async () => {
      await managementProcessor.runOnce();
      return detail(uuid);
    }, order => !order.management.inProcess, 25000);
  }
  async function change(order, kind, items) {
    const input = { commandId: randomUUID(), expectedVersion: order.version, reason: 'Проверка управления заказом', ...(items ? { items } : {}) };
    await http(`/v1/orders/${order.uuid}/${kind}`, input);
    return { order: await settled(order.uuid), input };
  }
  async function ready(quantities) {
    const scope = { ownerUuid: randomUUID(), shopUuid };
    for (let i = 0; i < quantities.length; i++) {
      await cartCall('cart.item.add', { ...scope, recordUuid: records[i], quantity: quantities[i], idempotencyKey: randomUUID() });
    }
    const cart = await cartCall('cart.get', scope);
    const draft = await orderCall('order.draft.create', { ...scope, cartUuid: cart.uuid, commandId: randomUUID(), items: cart.items.map(item => ({ recordUuid: item.recordUuid, quantity: item.quantity, expectedItemVersion: item.version })) });
    const confirmed = await orderCall('order.confirm', { ...scope, orderUuid: draft.uuid, commandId: randomUUID(), email: 'manager-smoke@example.org', phone: '+79991234567' });
    await until(async () => {
      await processor.runOnce();
      return detail(draft.uuid);
    }, order => order.status === 'ready');
    return { order: await detail(draft.uuid), scope, accessToken: confirmed.accessToken };
  }
  async function pay(fixture) {
    const paying = await orderCall('order.pay', { ...fixture.scope, orderUuid: fixture.order.uuid, commandId: randomUUID(), expectedVersion: fixture.order.version });
    await processor.runOnce();
    await paymentCall('payment.test.result', { paymentUuid: paying.paymentUuid, orderUuid: paying.uuid, commandId: randomUUID(), outcome: 'succeeded' });
    fixture.order = await until(() => detail(paying.uuid), value => value.status === 'paid');
    return fixture;
  }
  async function inventory(recordUuid) {
    return (await storeDb.query('SELECT quantity,reserved FROM record_inventory WHERE record_uuid=$1', [recordUuid]))[0];
  }

  const cancelled = await ready([1]);
  const original = JSON.stringify(cancelled.order.snapshot);
  const result = await change(cancelled.order, 'cancel');
  assert.equal(result.order.status, 'cancelled');
  assert.equal(result.order.management.currentTotal, '0.00');
  assert.equal(JSON.stringify(result.order.snapshot), original);
  assert.equal(result.order.operations[0].actorUuid, admin.actorUuid);
  await http(`/v1/orders/${cancelled.order.uuid}/cancel`, result.input);
  assert.equal((await detail(cancelled.order.uuid)).operations.length, 1);
  await http(`/v1/orders/${cancelled.order.uuid}/cancel`, { ...result.input, commandId: randomUUID() }, 409);

  const reduced = await ready([2]);
  const reducedSnapshot = JSON.stringify(reduced.order.snapshot);
  reduced.order = (await change(reduced.order, 'adjust', [{ recordUuid: records[0], quantity: 1 }])).order;
  assert.equal(reduced.order.management.currentTotal, '125.50');
  assert.equal(JSON.stringify(reduced.order.snapshot), reducedSnapshot);
  await pay(reduced);
  assert.equal(reduced.order.management.paidAmount, '125.50');
  const paidCancellation = (await change(reduced.order, 'cancel')).order;
  assert.equal(paidCancellation.status, 'cancelled');
  assert.equal(paidCancellation.management.refundedAmount, '125.50');
  assert.equal(paidCancellation.management.refundDueAmount, '0.00');
  const publicCancelled = await orderCall('order.getByAccessToken', { accessToken: reduced.accessToken });
  assert.equal(publicCancelled.management.currentTotal, '0.00');

  const adjusted = await ready([2]);
  const oldVersion = adjusted.order.version;
  const initialAgreement = JSON.stringify(adjusted.order.snapshot);
  const oldDeadline = adjusted.order.paymentDueAt;
  adjusted.order = (await change(adjusted.order, 'adjust', [{ recordUuid: records[0], quantity: 3 }])).order;
  assert.equal(adjusted.order.management.currentTotal, '376.50');
  assert.equal(adjusted.order.management.items[0].quantity, 3);
  assert.ok(new Date(adjusted.order.paymentDueAt) >= new Date(oldDeadline));
  await assert.rejects(orderCall('order.pay', { ...adjusted.scope, orderUuid: adjusted.order.uuid,
    commandId: randomUUID(), expectedVersion: oldVersion }), error => error.statusCode === 409);
  const preserved = { total: adjusted.order.management.currentTotal, deadline: adjusted.order.paymentDueAt };
  adjusted.order = (await change(adjusted.order, 'adjust', [{ recordUuid: records[0], quantity: 100 }])).order;
  assert.ok(adjusted.order.operations.some(operation => operation.kind === 'adjust' && operation.status === 'failed'));
  assert.equal(adjusted.order.management.currentTotal, preserved.total);
  assert.equal(adjusted.order.paymentDueAt, preserved.deadline);
  await pay(adjusted);
  adjusted.order = (await change(adjusted.order, 'fulfill', [{ recordUuid: records[0], quantity: 3 }])).order;
  assert.equal(adjusted.order.management.items[0].fulfilledQuantity, 3);
  adjusted.order = (await change(adjusted.order, 'return', [{ recordUuid: records[0], quantity: 3 }])).order;
  assert.equal(adjusted.order.management.refundedAmount, '376.50');
  adjusted.order = (await change(adjusted.order, 'restock', [{ recordUuid: records[0], quantity: 3 }])).order;
  assert.equal(JSON.stringify(adjusted.order.snapshot), initialAgreement);

  const fulfilled = await pay(await ready([2, 1]));
  const fulfilledSnapshot = JSON.stringify(fulfilled.order.snapshot);
  const stockBefore = await inventory(records[0]);
  fulfilled.order = (await change(fulfilled.order, 'fulfill', records.map(recordUuid => ({ recordUuid, quantity: 1 })))).order;
  assert.equal(fulfilled.order.status, 'completed');
  assert.equal(fulfilled.order.management.currentTotal, '251.00');
  assert.equal(fulfilled.order.management.refundedAmount, '125.50');
  const stockFulfilled = await inventory(records[0]);
  assert.equal(stockFulfilled.quantity, stockBefore.quantity - 1);
  assert.equal(stockFulfilled.reserved, stockBefore.reserved - 2);
  fulfilled.order = (await change(fulfilled.order, 'return', [{ recordUuid: records[0], quantity: 1 }])).order;
  assert.equal(fulfilled.order.management.refundedAmount, '251.00');
  assert.equal(fulfilled.order.management.currentTotal, '125.50');
  assert.deepEqual(await inventory(records[0]), stockFulfilled, 'A financial return must not restock physical goods');
  fulfilled.order = (await change(fulfilled.order, 'restock', [{ recordUuid: records[0], quantity: 1 }])).order;
  assert.equal((await inventory(records[0])).quantity, stockFulfilled.quantity + 1);
  assert.equal(fulfilled.order.management.items.find(item => item.recordUuid === records[0]).restockedQuantity, 1);
  assert.equal(JSON.stringify(fulfilled.order.snapshot), fulfilledSnapshot);
  await http(`/v1/orders/${fulfilled.order.uuid}/return`, { commandId: randomUUID(), expectedVersion: fulfilled.order.version, reason: 'Повторный возврат', items: [{ recordUuid: records[0], quantity: 1 }] }, 409);
  await http(`/v1/orders/${fulfilled.order.uuid}/restock`, { commandId: randomUUID(), expectedVersion: fulfilled.order.version, reason: 'Повторная приёмка', items: [{ recordUuid: records[0], quantity: 1 }] }, 409);

  const page = await http('/v1/orders?limit=1');
  assert.equal(page.items.length, 1);
  assert.ok(page.meta.nextToken);
  const next = await http(`/v1/orders?limit=1&nextToken=${encodeURIComponent(page.meta.nextToken)}`);
  assert.notEqual(next.items[0].uuid, page.items[0].uuid);
  assert.equal(page.totalRows, undefined);
  if (browser) {
    const preview = await pay(await ready([2, 1]));
    writeFileSync(context.previewManifest, JSON.stringify({ orderUuid: preview.order.uuid, accessToken: preview.accessToken }), { mode: 0o600 });
  }
  console.log('PASS: authenticated Admin HTTP → real Order/Store/Payment; cancellation, fixed-price correction, partial fulfillment/refund, return, separate restock, idempotency, version conflicts, cursor list');
};
