import { Link } from 'react-router-dom';
import { Construction } from 'lucide-react';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/Feedback';

export function NotFoundPage() {
  return (
    <Card>
      <EmptyState icon={Construction} title="Page not found" description="The page you are looking for does not exist."
        action={<Link to="/" className="text-sm font-medium text-ink underline underline-offset-2">Go to dashboard</Link>} />
    </Card>
  );
}
