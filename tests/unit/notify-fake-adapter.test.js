import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeNotifyAdapter } from '../../core/modules/notify/fake-adapter.js';

describe('fake notify adapter', () => {
  test('send() records the call and returns a provider message id', async () => {
    const adapter = createFakeNotifyAdapter();
    const result = await adapter.send({ channel: 'sms', to: '+64211234567', body: 'hi' });
    assert.ok(result.providerMessageId);
    assert.equal(result.status, 'sent');
    assert.equal(adapter.calls.length, 1);
    assert.equal(adapter.calls[0].to, '+64211234567');
  });

  test('failNextSends() makes the next N calls throw, then resumes succeeding', async () => {
    const adapter = createFakeNotifyAdapter();
    adapter.failNextSends(2);
    await assert.rejects(adapter.send({ channel: 'email', to: 'a@b.com', subject: 's', body: 'b' }));
    await assert.rejects(adapter.send({ channel: 'email', to: 'a@b.com', subject: 's', body: 'b' }));
    const result = await adapter.send({ channel: 'email', to: 'a@b.com', subject: 's', body: 'b' });
    assert.equal(result.status, 'sent');
  });
});
