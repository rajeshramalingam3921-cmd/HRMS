import { LEAVE_STATUS_LABELS, type LeaveStatusValue } from '@peopleos/shared';
import { Badge } from './ui/Feedback';

const TONE: Record<LeaveStatusValue, 'warning' | 'success' | 'danger' | 'neutral'> = {
  PENDING: 'warning', APPROVED: 'success', REJECTED: 'danger', CANCELLED: 'neutral',
};

export function RequestStatus({ status }: { status: LeaveStatusValue }) {
  return <Badge tone={TONE[status]}><span className="size-1.5 rounded-full bg-current" aria-hidden />{LEAVE_STATUS_LABELS[status]}</Badge>;
}
