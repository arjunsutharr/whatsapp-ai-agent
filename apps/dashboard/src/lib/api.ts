const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface FetchOptions extends RequestInit {
  token?: string;
}

async function apiFetch<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const { token, ...fetchOptions } = options;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((fetchOptions.headers as Record<string, string>) || {}),
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(`${API_URL}${path}`, {
    ...fetchOptions,
    headers,
  });

  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Request failed' }));
    throw new Error(error.error || `HTTP ${res.status}`);
  }

  return res.json();
}

export const api = {
  // Auth
  login: (password: string) =>
    apiFetch<{ success: boolean; data: { token: string } }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  // Dashboard
  getStats: (token: string) =>
    apiFetch<{ success: boolean; data: any }>('/api/dashboard/stats', { token }),

  getMetrics: (token: string, days = 7) =>
    apiFetch<{ success: boolean; data: any }>(`/api/dashboard/metrics?days=${days}`, { token }),

  // Chats
  getChats: (token: string, params?: Record<string, string>) => {
    const query = params ? '?' + new URLSearchParams(params).toString() : '';
    return apiFetch<{ success: boolean; data: any[]; total: number }>(`/api/chats${query}`, { token });
  },

  getChat: (token: string, id: string) =>
    apiFetch<{ success: boolean; data: any }>(`/api/chats/${id}`, { token }),

  updateChat: (token: string, id: string, data: Record<string, unknown>) =>
    apiFetch<{ success: boolean; data: any }>(`/api/chats/${id}`, {
      token,
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  sendMessage: (token: string, chatId: string, content: string) =>
    apiFetch<{ success: boolean; data: any }>(`/api/chats/${chatId}/messages`, {
      token,
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  clearContext: (token: string, chatId: string) =>
    apiFetch<{ success: boolean }>(`/api/chats/${chatId}/context`, {
      token,
      method: 'DELETE',
    }),

  // Settings
  getSettings: (token: string) =>
    apiFetch<{ success: boolean; data: any }>('/api/settings', { token }),

  updateSettings: (token: string, data: Record<string, unknown>) =>
    apiFetch<{ success: boolean; data: any }>('/api/settings', {
      token,
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  getBusinessProfile: (token: string) =>
    apiFetch<{ success: boolean; data: any }>('/api/settings/business-profile', { token }),

  updateBusinessProfile: (token: string, data: Record<string, unknown>) =>
    apiFetch<{ success: boolean; data: any }>('/api/settings/business-profile', {
      token,
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  // Emergency
  emergencyPause: (token: string) =>
    apiFetch<{ success: boolean }>('/api/emergency/pause', { token, method: 'POST' }),

  emergencyResume: (token: string) =>
    apiFetch<{ success: boolean }>('/api/emergency/resume', { token, method: 'POST' }),

  // Connection
  getConnectionStatus: () =>
    apiFetch<{ success: boolean; data: any }>('/health'),

  // WhatsApp
  getWhatsAppQR: (token: string) =>
    apiFetch<{ success: boolean; data: { qr: string | null; state: string; account?: { phoneNumber: string; name: string; platform: string } } }>('/api/whatsapp/qr', { token }),

  reconnectWhatsApp: (token: string) =>
    apiFetch<{ success: boolean; message: string }>('/api/whatsapp/reconnect', { token, method: 'POST' }),

  disconnectWhatsApp: (token: string) =>
    apiFetch<{ success: boolean; message: string }>('/api/whatsapp/disconnect', { token, method: 'POST' }),

  logoutWhatsApp: (token: string, clearData: boolean = false) =>
    apiFetch<{ success: boolean; message: string }>('/api/whatsapp/logout', { 
      token, 
      method: 'POST',
      body: JSON.stringify({ clearData }),
    }),

  // Booking — Slots
  getBookingSlots: (token: string, date: string, timezone = 'Asia/Kolkata') =>
    apiFetch<{ success: boolean; data: any[] }>(`/api/booking/slots?date=${date}&timezone=${timezone}`, { token }),

  // Booking — Appointments
  getAppointments: (token: string, params?: Record<string, string>) => {
    const query = params ? '?' + new URLSearchParams(params).toString() : '';
    return apiFetch<{ success: boolean; data: any[]; total: number }>(`/api/booking/appointments${query}`, { token });
  },

  getAppointment: (token: string, id: string) =>
    apiFetch<{ success: boolean; data: any }>(`/api/booking/appointments/${id}`, { token }),

  createAppointment: (token: string, data: Record<string, unknown>) =>
    apiFetch<{ success: boolean; data: any }>('/api/booking/appointments', {
      token, method: 'POST', body: JSON.stringify(data),
    }),

  updateAppointmentStatus: (token: string, id: string, status: string) =>
    apiFetch<{ success: boolean }>(`/api/booking/appointments/${id}`, {
      token, method: 'PATCH', body: JSON.stringify({ status }),
    }),

  rescheduleAppointment: (token: string, id: string, data: Record<string, string>) =>
    apiFetch<{ success: boolean; data: any }>(`/api/booking/appointments/${id}/reschedule`, {
      token, method: 'POST', body: JSON.stringify(data),
    }),

  // Booking — Availability
  getAvailability: (token: string) =>
    apiFetch<{ success: boolean; data: { rules: any[]; exceptionDays: any[] } }>('/api/booking/availability', { token }),

  updateAvailability: (token: string, rules: any[]) =>
    apiFetch<{ success: boolean; data: any[] }>('/api/booking/availability', {
      token, method: 'PUT', body: JSON.stringify({ rules }),
    }),

  deleteAvailabilityRule: (token: string, id: string) =>
    apiFetch<{ success: boolean }>(`/api/booking/availability/${id}`, { token, method: 'DELETE' }),

  // Booking — Exception Days
  createExceptionDay: (token: string, data: Record<string, unknown>) =>
    apiFetch<{ success: boolean; data: any }>('/api/booking/exception-days', {
      token, method: 'POST', body: JSON.stringify(data),
    }),

  deleteExceptionDay: (token: string, id: string) =>
    apiFetch<{ success: boolean }>(`/api/booking/exception-days/${id}`, { token, method: 'DELETE' }),

  // Booking — Blocked Slots
  getBlockedSlots: (token: string) =>
    apiFetch<{ success: boolean; data: any[] }>('/api/booking/blocked-slots', { token }),

  createBlockedSlot: (token: string, data: Record<string, unknown>) =>
    apiFetch<{ success: boolean; data: any }>('/api/booking/blocked-slots', {
      token, method: 'POST', body: JSON.stringify(data),
    }),

  deleteBlockedSlot: (token: string, id: string) =>
    apiFetch<{ success: boolean }>(`/api/booking/blocked-slots/${id}`, { token, method: 'DELETE' }),

  // Booking — Calendar
  getCalendarAuthUrl: (token: string) =>
    apiFetch<{ success: boolean; data: { url: string } }>('/api/booking/calendar/auth-url', { token }),

  getCalendarStatus: (token: string) =>
    apiFetch<{ success: boolean; data: any }>('/api/booking/calendar/status', { token }),

  disconnectCalendar: (token: string) =>
    apiFetch<{ success: boolean }>('/api/booking/calendar/disconnect', { token, method: 'POST' }),

  // Booking — Settings
  getBookingSettings: (token: string) =>
    apiFetch<{ success: boolean; data: any }>('/api/booking/settings', { token }),

  updateBookingSettings: (token: string, data: Record<string, unknown>) =>
    apiFetch<{ success: boolean; data: any }>('/api/booking/settings', {
      token, method: 'PUT', body: JSON.stringify(data),
    }),

  // Booking — Metrics
  getBookingMetrics: (token: string) =>
    apiFetch<{ success: boolean; data: any }>('/api/booking/metrics', { token }),
};
