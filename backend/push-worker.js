/**
 * Therapist Manager — Stateless Web Push Relay Worker (Cloudflare Workers Free Tier)
 * ---------------------------------------------------------------------------
 * Zero dependencies. Uses native Web Crypto (ECDSA P-256 VAPID + ECDH/HKDF/AES-GCM RFC 8291).
 *
 * Deploy steps:
 *   1. Cloudflare Dashboard -> Workers & Pages -> Create -> Create Worker.
 *   2. Paste this entire file and click Deploy.
 *   3. Copy your Worker URL (e.g. https://practiceflow-push.yourname.workers.dev).
 *   4. (Optional hardening) Add an Environment Variable `RELAY_SECRET` in Worker Settings
 *      and pass the same secret to `setupPushNotifications(workerUrl, relaySecret)` in Code.gs.
 */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    try {
      if (url.pathname === '/health' && request.method === 'GET') {
        return json({ ok: true, service: 'practiceflow-push' });
      }

      // Optional shared secret check (if RELAY_SECRET is configured on the Worker)
      if (env && env.RELAY_SECRET) {
        const provided = request.headers.get('X-Relay-Secret') || url.searchParams.get('secret') || '';
        if (provided !== env.RELAY_SECRET) {
          return json({ ok: false, error: 'Unauthorized relay secret.' }, 401);
        }
      }

      if (url.pathname === '/generate-vapid' && (request.method === 'GET' || request.method === 'POST')) {
        const pair = await generateVapidKeyPair();
        return json({ ok: true, ...pair });
      }

      if (url.pathname === '/push' && request.method === 'POST') {
        const body = await request.json();
        const { vapid, subscriptions, notification } = body || {};

        if (!vapid || !vapid.publicKey || !vapid.privateJwk) {
          return json({ ok: false, error: 'Missing VAPID keys.' }, 400);
        }
        if (!Array.isArray(subscriptions) || !subscriptions.length) {
          return json({ ok: true, sent: 0, failed: 0, expiredEndpoints: [] });
        }

        const payloadJson = JSON.stringify({
          title: notification?.title || 'Therapist Manager Reminder',
          body: notification?.body || '',
          tag: notification?.tag || 'practiceflow-reminder',
          url: notification?.url || './',
        });

        let sent = 0;
        let failed = 0;
        const expiredEndpoints = [];
        const errors = [];

        for (const sub of subscriptions) {
          if (!sub || !sub.endpoint || !sub.p256dh || !sub.auth) continue;
          try {
            const status = await sendWebPushMessage(sub, payloadJson, vapid);
            if (status >= 200 && status < 300) {
              sent += 1;
            } else if (status === 404 || status === 410) {
              failed += 1;
              expiredEndpoints.push(sub.endpoint);
            } else {
              failed += 1;
              errors.push(`HTTP ${status}`);
            }
          } catch (err) {
            failed += 1;
            errors.push(err.message || String(err));
          }
        }

        return json({ ok: true, sent, failed, expiredEndpoints, errors });
      }

      return json({ ok: false, error: 'Not found' }, 404);
    } catch (err) {
      return json({ ok: false, error: err.message || String(err) }, 500);
    }
  },
};

// ---------------------------------------------------------------------------
// VAPID Key Generation & Signing (RFC 8292)
// ---------------------------------------------------------------------------

async function generateVapidKeyPair() {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  const privateJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  return {
    publicKey: toBase64Url(rawPub),
    privateJwk,
  };
}

async function createVapidAuthHeader(endpoint, vapid) {
  const origin = new URL(endpoint).origin;
  const now = Math.floor(Date.now() / 1000);
  const header = toBase64Url(utf8(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = toBase64Url(
    utf8(
      JSON.stringify({
        aud: origin,
        exp: now + 12 * 3600,
        sub: vapid.subject || 'mailto:practiceflow@example.com',
      })
    )
  );

  const signingInput = `${header}.${claims}`;
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    vapid.privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      utf8(signingInput)
    )
  );

  const jwt = `${signingInput}.${toBase64Url(sig)}`;
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

// ---------------------------------------------------------------------------
// RFC 8291 Content Encryption (aes128gcm)
// ---------------------------------------------------------------------------

async function sendWebPushMessage(sub, payloadText, vapid) {
  const uaPublicBytes = fromBase64Url(sub.p256dh);
  const authSecretBytes = fromBase64Url(sub.auth);

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const localKeys = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', localKeys.publicKey));
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPublicKey },
      localKeys.privateKey,
      256
    )
  );

  const salt = crypto.getRandomValues(new Uint8Array(16));

  // PRK_key = HMAC-SHA256(authSecret, sharedSecret)
  const prkKey = await hmacSha256(authSecretBytes, sharedSecret);
  // key_info = "WebPush: info\0" || uaPublic (65B) || asPublic (65B)
  const keyInfo = concatBytes(utf8('WebPush: info\0'), uaPublicBytes, asPublicBytes);
  // IKM = HKDF-Expand(PRK_key, key_info, 32)
  const ikm = await hkdfExpand(prkKey, keyInfo, 32);

  // PRK = HMAC-SHA256(salt, IKM)
  const prk = await hmacSha256(salt, ikm);
  const cekBytes = await hkdfExpand(prk, utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonceBytes = await hkdfExpand(prk, utf8('Content-Encoding: nonce\0'), 12);

  const cekKey = await crypto.subtle.importKey(
    'raw',
    cekBytes,
    { name: 'AES-GCM' },
    false,
    ['encrypt']
  );

  // Append RFC 8188 / 8291 final-record padding delimiter (0x02)
  const plaintext = concatBytes(utf8(payloadText), new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonceBytes, tagLength: 128 },
      cekKey,
      plaintext
    )
  );

  // Header: salt (16B) | rs=4096 (4B BE) | idlen=65 (1B) | asPublic (65B)
  const header = new Uint8Array(16 + 4 + 1 + asPublicBytes.length);
  header.set(salt, 0);
  header[16] = 0x00;
  header[17] = 0x00;
  header[18] = 0x10;
  header[19] = 0x00;
  header[20] = asPublicBytes.length;
  header.set(asPublicBytes, 21);

  const body = concatBytes(header, ciphertext);
  const authHeader = await createVapidAuthHeader(sub.endpoint, vapid);

  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      TTL: '86400',
      Urgency: 'high',
      Authorization: authHeader,
    },
    body,
  });

  return res.status;
}

// ---------------------------------------------------------------------------
// Crypto & Byte Utilities
// ---------------------------------------------------------------------------

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}

async function hkdfExpand(prkBytes, infoBytes, length) {
  // For length <= 32, a single HMAC block (counter = 0x01) suffices
  const input = concatBytes(infoBytes, new Uint8Array([0x01]));
  const full = await hmacSha256(prkBytes, input);
  return full.slice(0, length);
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function utf8(str) {
  return new TextEncoder().encode(str);
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Relay-Secret',
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json;charset=utf-8',
      ...corsHeaders(),
    },
  });
}
