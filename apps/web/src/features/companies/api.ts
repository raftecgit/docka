import { apiRequest } from '@/lib/api';
import type {
  CompanyDetail,
  CompanyInput,
  CompanyPage,
  CompanyType,
  CompanyUpdate,
  Contact,
  ContactInput,
  HistoryEntry,
  StatusFilter,
} from '@docka/shared';

export { ApiFailure } from '@/lib/api';

const request = <T,>(locale: string, path: string, init: { method?: string; body?: unknown } = {}) =>
  apiRequest<T>(locale, path, init);

export const companiesApi = (locale: string) => ({
  list: (p: { q: string; type: CompanyType | ''; status: StatusFilter; page: number }) => {
    const qs = new URLSearchParams({ q: p.q, status: p.status, page: String(p.page), pageSize: '20' });
    if (p.type) qs.set('type', p.type);
    return request<CompanyPage>(locale, `/companies?${qs}`);
  },
  get: (id: string) => request<CompanyDetail>(locale, `/companies/${id}`),
  create: (body: CompanyInput) => request<CompanyDetail>(locale, '/companies', { method: 'POST', body }),
  update: (id: string, body: CompanyUpdate) => request<CompanyDetail>(locale, `/companies/${id}`, { method: 'PATCH', body }),
  history: (id: string) => request<HistoryEntry[]>(locale, `/companies/${id}/history`),
  addContact: (id: string, body: ContactInput) => request<Contact>(locale, `/companies/${id}/contacts`, { method: 'POST', body }),
  updateContact: (id: string, contactId: string, body: Partial<ContactInput>) =>
    request<Contact>(locale, `/companies/${id}/contacts/${contactId}`, { method: 'PATCH', body }),
  deleteContact: (id: string, contactId: string) => request<void>(locale, `/companies/${id}/contacts/${contactId}`, { method: 'DELETE' }),
});
