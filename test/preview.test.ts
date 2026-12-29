import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewTags } from '../server/preview.ts';

test('an invite link names the room and uses full addresses', () => {
  const tags = previewTags('https', 'ludo.example.com', 'abc234');
  assert.match(tags, /Join my ludo room ABC234/);
  assert.match(tags, /content="https:\/\/ludo\.example\.com\/share\.jpg"/);
});

test('request values cannot inject markup', () => {
  const tags = previewTags('javascript:', 'a.com', '"><script>');
  assert.ok(!/<script|javascript|"">/.test(tags));
  assert.match(tags, /http:\/\/a\.com\/share\.jpg/);
  assert.equal(previewTags('https', 'a.com"><script>', null), '');
});
