import crypto from 'crypto';

const TUYA_BASE_URL = process.env.TUYA_BASE_URL || 'https://openapi.tuyaus.com';
const CLIENT_ID = process.env.TUYA_CLIENT_ID!;
const CLIENT_SECRET = process.env.TUYA_CLIENT_SECRET!;

function signRequest(
  method: string,
  path: string,
  body = '',
  accessToken = ''
) {
  const t = Date.now().toString();
  const contentHash = crypto.createHash('sha256').update(body).digest('hex');
  const stringToSign = [method, contentHash, '', path].join('\n');
  const signStr = CLIENT_ID + accessToken + t + stringToSign;

  const sign = crypto
    .createHmac('sha256', CLIENT_SECRET)
    .update(signStr)
    .digest('hex')
    .toUpperCase();

  return { t, sign };
}

async function getAccessToken(): Promise<string> {
  const path = '/v1.0/token?grant_type=1';
  const { t, sign } = signRequest('GET', path);

  const res = await fetch(`${TUYA_BASE_URL}${path}`, {
    headers: {
      client_id: CLIENT_ID,
      sign,
      t,
      sign_method: 'HMAC-SHA256',
    },
    cache: 'no-store',
  });

  const data = await res.json();
  if (!data.success) {
    throw new Error(`Tuya token error: ${data.msg || 'unknown'}`);
  }
  return data.result.access_token;
}

export async function sendAcCommand(
  infraredId: string,
  remoteId: string,
  action: 'ON' | 'OFF',
  temp = 23
) {
  const token = await getAccessToken();
  const path = `/v2.0/infrareds/${infraredId}/air-conditioners/${remoteId}/scenes/command`;

  const body = JSON.stringify(
    action === 'ON'
      ? { power: 1, mode: 0, temp, wind: 0 }
      : { power: 0 }
  );

  const { t, sign } = signRequest('POST', path, body, token);

  const res = await fetch(`${TUYA_BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      client_id: CLIENT_ID,
      access_token: token,
      sign,
      t,
      sign_method: 'HMAC-SHA256',
    },
    body,
    cache: 'no-store',
  });

  const data = await res.json();
  if (!data.success) {
    throw new Error(`Tuya IR error: ${data.msg || 'unknown'}`);
  }
  return data.result;
}