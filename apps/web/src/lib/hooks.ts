import { useQuery } from '@tanstack/react-query';
import type { Branch, Department, Designation } from '@peopleos/shared';
import { api } from './api';
import { useAuth } from './auth';

export function useOrgLookups() {
  const { can } = useAuth();
  const enabled = can('org.read');
  const departments = useQuery({ queryKey: ['departments'], queryFn: () => api<Department[]>('/api/departments'), enabled });
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api<Branch[]>('/api/branches'), enabled });
  const designations = useQuery({ queryKey: ['designations'], queryFn: () => api<Designation[]>('/api/designations'), enabled });
  return { departments: departments.data ?? [], branches: branches.data ?? [], designations: designations.data ?? [] };
}
