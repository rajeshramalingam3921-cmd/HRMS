import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Download, FileText, Upload } from 'lucide-react';
import { DOCUMENT_CATEGORIES, DOCUMENT_CATEGORY_LABELS, type DocumentCategory, type EmployeeDocuments } from '@peopleos/shared';
import { api, downloadFile, qs, uploadFile } from '../lib/api';
import { errText, useSubmit } from '../lib/forms';
import { formatDate, formatDateTime } from '../lib/format';
import { Button, IconButton } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { Alert, Badge, EmptyState } from '../components/ui/Feedback';
import { Checkbox, Field, Input, Select } from '../components/ui/Form';
import { SkeletonRows, Table, Td, Th } from '../components/ui/Table';
import { useToast } from '../components/ui/Toast';

export const fileSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const ACCEPT = 'application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg';

/** A file input with the size check done before sending; the server still checks type and size. */
/** Honest label: files are only called scanned when ClamAV actually scanned them. */
export const scanLabel = (s: 'CLEAN' | 'NOT_SCANNED') => (s === 'CLEAN' ? 'Virus-scanned' : 'Not virus-scanned');

export function FilePicker({ file, setFile, maxMb, error }: { file: File | null; setFile: (f: File | null) => void; maxMb: number; error?: string }) {
  const [local, setLocal] = useState<string | null>(null);
  return (
    <Field label="File" required error={local ?? error} hint={file ? `${file.name} · ${fileSize(file.size)}` : `PDF, PNG or JPEG, up to ${maxMb} MB`}>
      {(p) => <Input {...p} type="file" accept={ACCEPT} className="py-1.5" onChange={(e) => {
        const f = e.target.files?.[0] ?? null;
        setLocal(f && f.size > maxMb * 1024 * 1024 ? `This file is ${fileSize(f.size)}; the limit is ${maxMb} MB.` : null);
        setFile(f && f.size <= maxMb * 1024 * 1024 ? f : null);
      }} />}
    </Field>
  );
}

function UploadDialog({ employeeId, maxMb, onClose }: { employeeId: string; maxMb: number; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({ category: 'ID_PROOF' as DocumentCategory, title: '', expiresOn: '' });
  const [file, setFile] = useState<File | null>(null);
  const m = useSubmit(() => {
    if (!file) throw new Error('Choose a file to upload.');
    return uploadFile(`/api/employees/${employeeId}/documents${qs({ ...v, name: file.name })}`, file);
  }, async () => { await qc.invalidateQueries({ queryKey: ['documents', employeeId] }); toast('success', 'Document uploaded'); onClose(); });
  return (
    <Dialog open onClose={onClose} title="Upload a document"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="doc-form" icon={<Upload className="size-4" />} loading={m.isPending}>Upload</Button></>}>
      <form id="doc-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {m.error && <Alert>{m.error}</Alert>}
        <Field label="Type of document" error={m.errors.category}>{(p) => (
          <Select {...p} value={v.category} onChange={(e) => setV({ ...v, category: e.target.value as DocumentCategory })}>
            {DOCUMENT_CATEGORIES.map((c) => <option key={c} value={c}>{DOCUMENT_CATEGORY_LABELS[c]}</option>)}
          </Select>)}
        </Field>
        <Field label="Title" required error={m.errors.title} hint="e.g. Passport, Degree certificate">{(p) => <Input {...p} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}</Field>
        <Field label="Expires on" error={m.errors.expiresOn} hint="Optional, for passports, visas and similar">{(p) => <Input {...p} type="date" value={v.expiresOn} onChange={(e) => setV({ ...v, expiresOn: e.target.value })} />}</Field>
        <FilePicker file={file} setFile={setFile} maxMb={maxMb} />
        <p className="text-xs text-muted">Files are encrypted when stored. Only you and HR staff who may see personal details can open them; each download is recorded.</p>
      </form>
    </Dialog>
  );
}

export function DocumentsPanel({ employeeId }: { employeeId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [showArchived, setShowArchived] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [archiving, setArchiving] = useState<string | null>(null);
  const reason = useRef<HTMLInputElement>(null);
  const { data, isPending, error } = useQuery({ queryKey: ['documents', employeeId, showArchived], queryFn: () => api<EmployeeDocuments>(`/api/employees/${employeeId}/documents?archived=${showArchived}`) });
  const archive = useSubmit((id: string) => api(`/api/documents/${id}/archive`, { method: 'POST', body: { reason: reason.current?.value ?? '' } }),
    async () => { await qc.invalidateQueries({ queryKey: ['documents', employeeId] }); toast('success', 'Document archived'); setArchiving(null); });
  const get = async (id: string, name: string) => { try { await downloadFile(`/api/documents/${id}/download`, name); } catch (e) { toast('error', errText(e)); } };
  return (
    <Card>
      <CardHeader title="Documents" description="Identity, education, employment and other records. Archived, never deleted."
        actions={<div className="flex items-center gap-3"><Checkbox label="Show archived" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          {data?.canUpload && <Button size="sm" variant="primary" icon={<Upload className="size-4" />} onClick={() => setUploading(true)}>Upload</Button>}</div>} />
      {error ? <div className="p-4"><Alert>{errText(error)}</Alert></div> : (
        <Table caption="Documents">
          <thead><tr><Th>Document</Th><Th className="hidden md:table-cell">Type</Th><Th className="hidden sm:table-cell">Expires</Th><Th className="hidden lg:table-cell">Uploaded</Th><Th className="w-24"><span className="sr-only">Actions</span></Th></tr></thead>
          <tbody>
            {isPending ? <SkeletonRows cols={5} rows={2} /> : data?.documents.map((d) => (
              <tr key={d.id} className={d.status === 'ARCHIVED' ? 'text-muted' : ''}>
                <Td><p className="font-medium">{d.title}</p><p className="text-xs text-muted">{d.file.name} · {fileSize(d.file.size)} · {scanLabel(d.file.scanStatus)}</p>
                  {d.status === 'ARCHIVED' && <p className="text-xs">Archived by {d.archivedBy} · {d.archiveReason}</p>}</Td>
                <Td className="hidden md:table-cell">{DOCUMENT_CATEGORY_LABELS[d.category as DocumentCategory] ?? d.category}</Td>
                <Td className="hidden sm:table-cell">{d.expiresOn ? <>{formatDate(d.expiresOn)}{d.expiry === 'EXPIRED' && <> <Badge tone="danger">Expired</Badge></>}{d.expiry === 'EXPIRING' && <> <Badge tone="warning">Expiring</Badge></>}</> : '—'}</Td>
                <Td className="hidden text-xs text-muted lg:table-cell">{d.uploadedBy}<br />{formatDateTime(d.createdAt)}</Td>
                <Td><div className="flex gap-1">
                  <IconButton label={`Download ${d.title}`} onClick={() => get(d.id, d.file.name)}><Download className="size-4" /></IconButton>
                  {data.canArchive && d.status === 'ACTIVE' && <IconButton label={`Archive ${d.title}`} onClick={() => setArchiving(d.id)}><Archive className="size-4" /></IconButton>}
                </div></Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {data?.documents.length === 0 && <EmptyState icon={FileText} title="No documents" description={data.canUpload ? 'Upload identity proofs, certificates and letters here.' : 'Nothing has been uploaded yet.'} />}
      {uploading && data && <UploadDialog employeeId={employeeId} maxMb={data.maxUploadMb} onClose={() => setUploading(false)} />}
      <Dialog open={!!archiving} onClose={() => setArchiving(null)} size="sm" title="Archive document"
        footer={<><Button onClick={() => setArchiving(null)}>Cancel</Button><Button variant="danger" loading={archive.isPending} onClick={() => archiving && archive.mutate(archiving)}>Archive</Button></>}>
        <div className="space-y-3">
          {archive.error && <Alert>{archive.error}</Alert>}
          <p className="text-sm text-muted">The file is kept for the record but hidden from the list.</p>
          <Field label="Reason" required error={archive.errors.reason}>{(p) => <Input {...p} ref={reason} />}</Field>
        </div>
      </Dialog>
    </Card>
  );
}
