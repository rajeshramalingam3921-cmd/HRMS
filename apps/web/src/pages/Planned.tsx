import { Link, useParams } from 'react-router-dom';
import { Construction } from 'lucide-react';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/Feedback';
import { PageHeader } from '../components/ui/PageHeader';
import { NAV_SECTIONS } from '../components/layout/nav';

const SCOPE: Record<string, string> = {
  recruitment: 'Job requisitions, candidate pipeline, interview scorecards and offers.',
  onboarding: 'Configurable onboarding and exit checklists, document collection and asset assignment.',
  attendance: 'Shifts, check-in/out, exceptions and approved corrections with audit history.',
  leave: 'Leave types, accrual policies, balance ledger and approval chains.',
  payroll: 'Salary structures, configurable statutory components, payroll runs with review and locking.',
  performance: 'Goals, review cycles, feedback and development plans.',
  learning: 'Training programmes, certifications and skills inventory.',
  helpdesk: 'HR tickets with categories, SLAs and a policy library.',
  reports: 'Workforce, attendance, leave and payroll reports with permission-aware exports.',
  'ai-assistant': 'Policy Q&A and report summaries that respect the same access rules. It will not make employment decisions.',
};

export function PlannedModulePage() {
  const { module = '' } = useParams();
  const item = NAV_SECTIONS.flatMap((s) => s.items).find((i) => i.to === `/modules/${module}`);
  const title = item?.label ?? 'Module';
  return (
    <>
      <PageHeader title={title} crumbs={[{ label: 'Home', to: '/' }, { label: title }]} />
      <Card>
        <EmptyState icon={item?.icon ?? Construction} title={`${title} is not enabled yet`}
          description={`${SCOPE[module] ?? ''} It is on the PeopleOS roadmap. No data is shown here until the module is built and holds real records.`}
          action={<Link to="/" className="text-sm font-medium text-ink underline underline-offset-2">Back to dashboard</Link>} />
      </Card>
    </>
  );
}

export function NotFoundPage() {
  return (
    <Card>
      <EmptyState icon={Construction} title="Page not found" description="The page you are looking for does not exist."
        action={<Link to="/" className="text-sm font-medium text-ink underline underline-offset-2">Go to dashboard</Link>} />
    </Card>
  );
}
