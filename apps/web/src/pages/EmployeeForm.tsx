import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import {
  EMPLOYEE_STATUS_LABELS, EMPLOYEE_STATUSES, EMPLOYMENT_TYPE_LABELS, EMPLOYMENT_TYPES, GENDERS,
  type EmergencyContact, type EmployeeDetail,
} from '@peopleos/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { humanize } from '../lib/format';
import { useOrgLookups } from '../lib/hooks';
import { EmployeePicker } from '../components/EmployeePicker';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/Dialog';
import { Alert, Skeleton } from '../components/ui/Feedback';
import { Field, Input, Select, Textarea } from '../components/ui/Form';
import { PageHeader } from '../components/ui/PageHeader';
import { useToast } from '../components/ui/Toast';

const TEXT_FIELDS = [
  'employeeCode', 'firstName', 'lastName', 'workEmail', 'workPhone', 'branchId', 'departmentId', 'designationId',
  'employmentType', 'status', 'dateOfJoining', 'probationEndDate', 'confirmationDate', 'exitDate', 'exitReason',
] as const;
const SENSITIVE_FIELDS = ['personalEmail', 'personalPhone', 'dateOfBirth', 'gender', 'addressLine', 'city', 'state', 'postalCode'] as const;
type FormState = Record<(typeof TEXT_FIELDS)[number] | (typeof SENSITIVE_FIELDS)[number], string>;

const EMPTY: FormState = {
  employeeCode: '', firstName: '', lastName: '', workEmail: '', workPhone: '', branchId: '', departmentId: '', designationId: '',
  employmentType: 'FULL_TIME', status: 'PROBATION', dateOfJoining: new Date().toISOString().slice(0, 10), probationEndDate: '',
  confirmationDate: '', exitDate: '', exitReason: '', personalEmail: '', personalPhone: '', dateOfBirth: '', gender: '',
  addressLine: '', city: '', state: '', postalCode: '',
};

function fromDetail(e: EmployeeDetail): FormState {
  const s = e.sensitive;
  return {
    employeeCode: e.employeeCode, firstName: e.firstName, lastName: e.lastName, workEmail: e.workEmail ?? '', workPhone: e.workPhone ?? '',
    branchId: e.branch?.id ?? '', departmentId: e.department?.id ?? '', designationId: e.designation?.id ?? '',
    employmentType: e.employmentType, status: e.status, dateOfJoining: e.dateOfJoining, probationEndDate: e.probationEndDate ?? '',
    confirmationDate: e.confirmationDate ?? '', exitDate: e.exitDate ?? '', exitReason: e.exitReason ?? '',
    personalEmail: s?.personalEmail ?? '', personalPhone: s?.personalPhone ?? '', dateOfBirth: s?.dateOfBirth ?? '',
    gender: s?.gender ?? '', addressLine: s?.addressLine ?? '', city: s?.city ?? '', state: s?.state ?? '', postalCode: s?.postalCode ?? '',
  };
}

export function EmployeeFormPage() {
  const { id } = useParams();
  const isEdit = !!id;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { can } = useAuth();
  const canSensitive = can('employee.sensitive.update');
  const { departments, branches, designations } = useOrgLookups();

  const existing = useQuery({ queryKey: ['employee', id], queryFn: () => api<EmployeeDetail>(`/api/employees/${id}`), enabled: isEdit });
  const initial = useMemo(() => (existing.data ? fromDetail(existing.data) : EMPTY), [existing.data]);
  const initialManager = existing.data?.manager ? { id: existing.data.manager.id, label: `${existing.data.manager.fullName} (${existing.data.manager.employeeCode})` } : null;
  const initialContacts = existing.data?.sensitive?.emergencyContacts ?? [];

  const [form, setForm] = useState<FormState>(EMPTY);
  const [manager, setManager] = useState<{ id: string; label: string } | null>(null);
  const [contacts, setContacts] = useState<EmergencyContact[]>([]);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<{ message: string; conflict?: boolean } | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);

  useEffect(() => {
    setForm(initial);
    setManager(initialManager);
    setContacts(initialContacts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial]);

  const dirty = JSON.stringify(form) !== JSON.stringify(initial) || manager?.id !== initialManager?.id
    || JSON.stringify(contacts) !== JSON.stringify(initialContacts);

  const set = (k: keyof FormState) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    setFieldErrors((fe) => { const n = { ...fe }; delete n[k]; return n; });
  };

  const save = useMutation({
    mutationFn: async () => {
      const payload: Record<string, unknown> = {};
      const fields = canSensitive ? [...TEXT_FIELDS, ...SENSITIVE_FIELDS] : TEXT_FIELDS;
      for (const k of fields) {
        if (!isEdit || form[k] !== initial[k]) payload[k] = form[k] === '' ? (k === 'lastName' ? '' : null) : form[k];
      }
      if (!isEdit) {
        for (const k of Object.keys(payload)) if (payload[k] === null) delete payload[k];
      }
      if (!isEdit || manager?.id !== initialManager?.id) payload.managerId = manager?.id ?? null;
      if (canSensitive && (!isEdit || JSON.stringify(contacts) !== JSON.stringify(initialContacts))) payload.emergencyContacts = contacts;
      if (isEdit) {
        payload.version = existing.data!.version;
        return api<EmployeeDetail>(`/api/employees/${id}`, { method: 'PATCH', body: payload }).then((r) => r.id);
      }
      return api<{ id: string }>('/api/employees', { method: 'POST', body: payload }).then((r) => r.id);
    },
    onSuccess: async (savedId) => {
      await qc.invalidateQueries({ queryKey: ['employees'] });
      await qc.invalidateQueries({ queryKey: ['employee', savedId] });
      await qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast('success', isEdit ? 'Employee updated' : 'Employee created');
      navigate(`/employees/${savedId}`);
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setFieldErrors(err.fields ?? {});
        setFormError({ message: err.message, conflict: err.status === 409 && !err.fields });
      } else setFormError({ message: 'Could not save. Please try again.' });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFieldErrors({});
    save.mutate();
  };
  const cancel = () => (dirty ? setConfirmLeave(true) : navigate(isEdit ? `/employees/${id}` : '/employees'));

  if (isEdit && existing.isPending) return <Card className="p-6"><Skeleton className="h-64" /></Card>;
  if (isEdit && existing.error) return <Alert title="Could not load employee">{(existing.error as Error).message}</Alert>;
  if (isEdit && existing.data && !existing.data.canEdit) return <Alert title="Not permitted">You do not have permission to edit this employee.</Alert>;

  const err = (k: string) => fieldErrors[k];
  const showExit = form.status === 'EXITED' || form.status === 'NOTICE_PERIOD' || !!form.exitDate;

  return (
    <>
      <PageHeader
        title={isEdit ? `Edit ${existing.data?.fullName ?? 'employee'}` : 'Add employee'}
        crumbs={[{ label: 'Home', to: '/' }, { label: 'Employees', to: '/employees' }, ...(isEdit && existing.data ? [{ label: existing.data.fullName, to: `/employees/${id}` }] : []), { label: isEdit ? 'Edit' : 'New' }]}
      />
      <form onSubmit={submit} noValidate className="space-y-4">
        {formError && (
          <Alert title={formError.conflict ? 'This record changed while you were editing' : 'Could not save'}>
            {formError.message}
            {formError.conflict && <div className="mt-2"><Button size="sm" onClick={() => { void existing.refetch(); setFormError(null); }}>Reload latest version</Button></div>}
          </Alert>
        )}

        <Card>
          <CardHeader title="Basic information" />
          <div className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Employee ID" required error={err('employeeCode')} hint="Letters, numbers, - and _">
              {(p) => <Input {...p} value={form.employeeCode} onChange={set('employeeCode')} maxLength={30} required />}
            </Field>
            <Field label="First name" required error={err('firstName')}>{(p) => <Input {...p} value={form.firstName} onChange={set('firstName')} maxLength={80} required autoComplete="off" />}</Field>
            <Field label="Last name" error={err('lastName')}>{(p) => <Input {...p} value={form.lastName} onChange={set('lastName')} maxLength={80} autoComplete="off" />}</Field>
            <Field label="Work email" error={err('workEmail')}>{(p) => <Input {...p} type="email" value={form.workEmail} onChange={set('workEmail')} autoComplete="off" />}</Field>
            <Field label="Work phone" error={err('workPhone')}>{(p) => <Input {...p} type="tel" value={form.workPhone} onChange={set('workPhone')} maxLength={20} />}</Field>
          </div>
        </Card>

        <Card>
          <CardHeader title="Employment" />
          <div className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Department" error={err('departmentId')}>{(p) => (
              <Select {...p} value={form.departmentId} onChange={set('departmentId')}>
                <option value="">Not assigned</option>
                {departments.filter((d) => d.isActive || d.id === form.departmentId).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>)}
            </Field>
            <Field label="Designation" error={err('designationId')}>{(p) => (
              <Select {...p} value={form.designationId} onChange={set('designationId')}>
                <option value="">Not assigned</option>
                {designations.filter((d) => d.isActive || d.id === form.designationId).map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
              </Select>)}
            </Field>
            <Field label="Location" error={err('branchId')}>{(p) => (
              <Select {...p} value={form.branchId} onChange={set('branchId')}>
                <option value="">Not assigned</option>
                {branches.filter((b) => b.isActive || b.id === form.branchId).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>)}
            </Field>
            <Field label="Reporting manager" error={err('managerId')}>
              {(p) => <EmployeePicker id={p.id} invalid={p['aria-invalid']} describedBy={p['aria-describedby']} value={manager} onChange={(v) => { setManager(v); setFieldErrors((f) => ({ ...f, managerId: '' })); }} excludeId={id} />}
            </Field>
            <Field label="Employment type" required error={err('employmentType')}>{(p) => (
              <Select {...p} value={form.employmentType} onChange={set('employmentType')}>
                {EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{EMPLOYMENT_TYPE_LABELS[t]}</option>)}
              </Select>)}
            </Field>
            <Field label="Status" required error={err('status')}>{(p) => (
              <Select {...p} value={form.status} onChange={set('status')}>
                {EMPLOYEE_STATUSES.map((s) => <option key={s} value={s}>{EMPLOYEE_STATUS_LABELS[s]}</option>)}
              </Select>)}
            </Field>
            <Field label="Date of joining" required error={err('dateOfJoining')}>{(p) => <Input {...p} type="date" value={form.dateOfJoining} onChange={set('dateOfJoining')} required />}</Field>
            <Field label="Probation end date" error={err('probationEndDate')}>{(p) => <Input {...p} type="date" value={form.probationEndDate} onChange={set('probationEndDate')} />}</Field>
            <Field label="Confirmation date" error={err('confirmationDate')}>{(p) => <Input {...p} type="date" value={form.confirmationDate} onChange={set('confirmationDate')} />}</Field>
            {showExit && <>
              <Field label="Exit date" required={form.status === 'EXITED'} error={err('exitDate')}>{(p) => <Input {...p} type="date" value={form.exitDate} onChange={set('exitDate')} />}</Field>
              <Field label="Exit reason" error={err('exitReason')} className="sm:col-span-2">{(p) => <Textarea {...p} value={form.exitReason} onChange={set('exitReason')} maxLength={500} rows={2} />}</Field>
            </>}
          </div>
        </Card>

        {canSensitive && (
          <Card>
            <CardHeader title="Personal details" description="Restricted fields: visible only to authorised HR roles and the employee." />
            <div className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Personal email" error={err('personalEmail')}>{(p) => <Input {...p} type="email" value={form.personalEmail} onChange={set('personalEmail')} autoComplete="off" />}</Field>
              <Field label="Personal phone" error={err('personalPhone')}>{(p) => <Input {...p} type="tel" value={form.personalPhone} onChange={set('personalPhone')} maxLength={20} />}</Field>
              <Field label="Date of birth" error={err('dateOfBirth')}>{(p) => <Input {...p} type="date" value={form.dateOfBirth} onChange={set('dateOfBirth')} />}</Field>
              <Field label="Gender" error={err('gender')}>{(p) => (
                <Select {...p} value={form.gender} onChange={set('gender')}>
                  <option value="">Not specified</option>
                  {GENDERS.map((g) => <option key={g} value={g}>{humanize(g.toLowerCase())}</option>)}
                </Select>)}
              </Field>
              <Field label="Address" error={err('addressLine')} className="sm:col-span-2">{(p) => <Input {...p} value={form.addressLine} onChange={set('addressLine')} maxLength={300} />}</Field>
              <Field label="City" error={err('city')}>{(p) => <Input {...p} value={form.city} onChange={set('city')} maxLength={80} />}</Field>
              <Field label="State" error={err('state')}>{(p) => <Input {...p} value={form.state} onChange={set('state')} maxLength={80} />}</Field>
              <Field label="PIN code" error={err('postalCode')}>{(p) => <Input {...p} inputMode="numeric" value={form.postalCode} onChange={set('postalCode')} maxLength={12} />}</Field>
            </div>
            <div className="border-t border-line p-4">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-sm font-semibold">Emergency contacts</p>
                <Button size="sm" icon={<Plus className="size-4" />} disabled={contacts.length >= 5}
                  onClick={() => setContacts((c) => [...c, { name: '', relationship: '', phone: '' }])}>Add contact</Button>
              </div>
              {contacts.length === 0 && <p className="text-sm text-muted">No emergency contacts.</p>}
              <div className="space-y-3">
                {contacts.map((c, i) => (
                  <fieldset key={i} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
                    <legend className="sr-only">Emergency contact {i + 1}</legend>
                    {(['name', 'relationship', 'phone'] as const).map((k) => (
                      <Field key={k} label={humanize(k)} required error={err(`emergencyContacts.${i}.${k}`)}>
                        {(p) => <Input {...p} type={k === 'phone' ? 'tel' : 'text'} value={c[k]} onChange={(e) => setContacts((all) => all.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)))} />}
                      </Field>
                    ))}
                    <Button variant="ghost" aria-label={`Remove emergency contact ${i + 1}`} icon={<Trash2 className="size-4 text-danger" />}
                      onClick={() => setContacts((all) => all.filter((_, j) => j !== i))} />
                  </fieldset>
                ))}
              </div>
            </div>
          </Card>
        )}

        <div className="sticky bottom-0 -mx-4 flex justify-end gap-2 border-t border-line bg-bg/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
          <Button onClick={cancel}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={isEdit && !dirty}>{isEdit ? 'Save changes' : 'Create employee'}</Button>
        </div>
      </form>
      <ConfirmDialog open={confirmLeave} onCancel={() => setConfirmLeave(false)} danger confirmLabel="Discard changes"
        onConfirm={() => navigate(isEdit ? `/employees/${id}` : '/employees')} title="Discard unsaved changes?"
        message="Your changes to this employee have not been saved." />
    </>
  );
}
