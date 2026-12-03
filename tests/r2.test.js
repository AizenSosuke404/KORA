'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { presign } = require('../backend/lib/r2');

// Exemple officiel de la documentation AWS S3 (URL pré-signée GET, SigV4).
test('SigV4 : reproduit le vecteur de test officiel AWS', () => {
  const url = presign({
    method: 'GET',
    host: 'examplebucket.s3.amazonaws.com',
    path: '/test.txt',
    region: 'us-east-1',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    expires: 86400,
    now: new Date('2013-05-24T00:00:00Z'),
  });
  assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
});

test('SigV4 : les caractères spéciaux du chemin sont encodés', () => {
  const url = presign({
    host: 'h.example.com', path: '/b/uid/é file (1).png', accessKeyId: 'a', secretAccessKey: 'b', now: new Date('2026-01-01T00:00:00Z'),
  });
  assert.ok(url.includes('/b/uid/%C3%A9%20file%20%281%29.png?'));
});
