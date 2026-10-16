import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { render, resolveTemplates, DEFAULT_TEMPLATES } from '../../core/modules/notify/templates.js';

describe('render()', () => {
  test('substitutes every known merge field', () => {
    const out = render('Hi {{name}}, booking {{ref}} is {{total}}.', { name: 'Kate', ref: 'AB12CD', total: '$50.00' });
    assert.equal(out, 'Hi Kate, booking AB12CD is $50.00.');
  });

  test('substitutes a missing field with an empty string rather than leaving the token', () => {
    const out = render('Hi {{name}}!', {});
    assert.equal(out, 'Hi !');
  });

  test('leaves the string unchanged when it has no merge fields', () => {
    assert.equal(render('No fields here.', { name: 'x' }), 'No fields here.');
  });
});

describe('resolveTemplates()', () => {
  test('falls back to DEFAULT_TEMPLATES when the venue config has "TODO"', () => {
    const config = { notifications: { templates: 'TODO' } };
    assert.equal(resolveTemplates(config), DEFAULT_TEMPLATES);
  });

  test('falls back to DEFAULT_TEMPLATES for a "TODO(verify)..." placeholder too', () => {
    const config = { notifications: { templates: 'TODO(verify): write real copy' } };
    assert.equal(resolveTemplates(config), DEFAULT_TEMPLATES);
  });

  test('uses the venue\'s own templates when a real object is given', () => {
    const custom = { booking_confirmed: { sms: 'custom copy' } };
    const config = { notifications: { templates: custom } };
    assert.equal(resolveTemplates(config), custom);
  });

  test('DEFAULT_TEMPLATES covers every notification event with no unknown merge fields', () => {
    const WHITELIST = ['name', 'ref', 'date', 'time', 'package', 'total', 'manage_url'];
    const pattern = /\{\{\s*([^}\s]+)\s*\}\}/g;
    for (const [event, t] of Object.entries(DEFAULT_TEMPLATES)) {
      for (const text of [t.sms, t.email?.subject, t.email?.body].filter(Boolean)) {
        for (const match of text.matchAll(pattern)) {
          assert.ok(WHITELIST.includes(match[1]), `${event}: unknown merge field {{${match[1]}}}`);
        }
      }
    }
  });
});
