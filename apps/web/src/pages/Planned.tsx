import { Link, useParams } from 'react-router-dom';
import { Construction } from 'lucide-react';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/Feedback';
import { PageHeader } from '../components/ui/PageHeader';
import { NAV_SECTIONS } from '../components/layout/nav';

const SCOPE: Record<string, string> = {
  learning: 'Training programmes, certifications and skills inventory.',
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
