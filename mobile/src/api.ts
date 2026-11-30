import * as SecureStore from 'expo-secure-store';

const API = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';
type AuthResult = { accessToken: string; refreshToken: string; user: { id: string; email: string; role: 'OWNER'|'ADMIN'|'CUSTOMER' } };

export async function login(email: string, password: string) {
  const result = await request<AuthResult>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
  await SecureStore.setItemAsync('session', JSON.stringify(result));
  return result;
}

export async function session(): Promise<AuthResult | null> {
  const raw = await SecureStore.getItemAsync('session');
  return raw ? JSON.parse(raw) as AuthResult : null;
}

export async function logout() { await SecureStore.deleteItemAsync('session'); }

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const auth = await session();
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json');
  if (auth) headers.set('authorization', `Bearer ${auth.accessToken}`);
  const response = await fetch(`${API}${path}`, { ...init, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ message: 'Falha de conexão com o servidor.' }));
    throw new Error(body.message ?? 'Não foi possível concluir a operação.');
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, { ...init, headers: { 'content-type': 'application/json', ...init.headers } });
  const body = await response.json();
  if (!response.ok) throw new Error(body.message ?? 'Não foi possível entrar.');
  return body as T;
}
