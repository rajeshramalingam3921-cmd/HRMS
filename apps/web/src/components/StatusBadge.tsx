import { EMPLOYEE_STATUS_LABELS, type EmployeeStatus } from '@peopleos/shared';
import { Badge } from './ui/Feedback';

const TONE: Record<EmployeeStatus, 'success' | 'info' | 'warning' | 'neutral' | 'danger'> = {
  ACTIVE: 'success', PROBATION: 'info', NOTICE_PERIOD: 'warning', INACTIVE: 'neutral', EXITED: 'neutral',
};

export function StatusBadge({ status }: { status: EmployeeStatus }) {
  return (
    <Badge tone={TONE[status]}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      {EMPLOYEE_STATUS_LABELS[status]}
    </Badge>
  );
}
