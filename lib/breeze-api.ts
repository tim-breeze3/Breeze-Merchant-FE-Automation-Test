// lib/breeze-api.ts
// Typed client for the Breeze Payments API (sandbox: api.breeze.cash)
// Auth: HTTP Basic — API key as username, empty password.

const BASE = 'https://api.breeze.cash';

function authHeader(): string {
  const key = process.env.BREEZE_API_KEY;
  if (!key) throw new Error('BREEZE_API_KEY is not set');
  return 'Basic ' + Buffer.from(`${key}:`).toString('base64');
}

async function request<T>(method: string, path: string, body?: object): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: authHeader() },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json() as { status: string; data: T };
  if (json.status !== 'SUCCEEDED') {
    throw new Error(`Breeze API ${method} ${path} → ${JSON.stringify(json)}`);
  }
  return json.data;
}

export interface PaymentPage { id: string; clientSecret: string; url: string; status: string; }
export interface PayoutPage  { id: string; url: string; status: string; }
export interface Customer    { id: string; email: string; referenceId: string; }

export const breezeApi = {
  createCustomer: (opts: { email: string; referenceId: string; firstName?: string; lastName?: string }) =>
    request<Customer>('POST', '/v1/customers', opts),

  createPaymentPage: (opts: { amount: number; currency: string; customerId?: string; clientReferenceId?: string }) =>
    request<PaymentPage>('POST', '/v1/payment_pages', opts),

  getPaymentPageStatus: async (id: string) => {
    const d = await request<PaymentPage>('GET', `/v1/payment_pages/${id}`);
    return d.status;
  },

  expirePaymentPage: (id: string) =>
    request('POST', `/v1/payment_pages/${id}/expire`),

  createPayoutPage: (opts: { customerId: string; amount: number; currency: string; clientReferenceId?: string }) =>
    request<PayoutPage>('POST', '/v1/payout_pages', opts),

  getPayoutPageStatus: async (id: string) => {
    const d = await request<PayoutPage>('GET', `/v1/payout_pages/${id}`);
    return d.status;
  },

  advancePayoutStatus: (id: string, action: 'confirm' | 'release') =>
    request('POST', `/v1/payout_pages/${id}/sandbox/${action}`),
};
