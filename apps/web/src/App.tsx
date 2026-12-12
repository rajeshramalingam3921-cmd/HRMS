import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import type { Permission } from '@peopleos/shared';
import { Loader2, ShieldAlert } from 'lucide-react';
import { useAuth } from './lib/auth';
import { AppShell } from './components/layout/AppShell';
import { Card } from './components/ui/Card';
import { EmptyState } from './components/ui/Feedback';
import { AccountPage } from './pages/Account';
import { AuditLogPage } from './pages/AuditLog';
import { PrivacyPage } from './pages/Privacy';
import { DashboardPage } from './pages/Dashboard';
import { EmployeeDetailPage } from './pages/EmployeeDetail';
import { EmployeeFormPage } from './pages/EmployeeForm';
import { EmployeesPage } from './pages/Employees';
import { LeavePage } from './pages/Leave';
import { AttendancePage } from './pages/Attendance';
import { PayrollPage } from './pages/Payroll';
import { PayrollRunPage } from './pages/PayrollRun';
import { SettlementPage } from './pages/Settlements';
import { PayslipPage, PayslipsPage } from './pages/Payslips';
import { LoginPage } from './pages/Login';
import { ResetPasswordPage } from './pages/ResetPassword';
import { UsersPage } from './pages/Users';
import { OrganizationPage } from './pages/Organization';
import { NotFoundPage } from './pages/NotFound';
import { LearningPage } from './pages/Learning';
import { ReportsPage } from './pages/Reports';
import { AssistantPage } from './pages/Assistant';
import { CandidatePage, RecruitmentPage, RequisitionPage } from './pages/Recruitment';
import { ChecklistPage, LifecyclePage } from './pages/Lifecycle';
import { PerformancePage } from './pages/Performance';
import { HelpdeskPage, TicketPage } from './pages/Helpdesk';
import { PoliciesPage, PolicyPage } from './pages/Policies';

function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="flex h-full items-center justify-center" role="status" aria-label="Loading"><Loader2 className="size-6 animate-spin text-muted" /></div>;
  if (!me) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <>{children}</>;
}

/** UX guard only — the API enforces every permission independently. */
function Gate({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { can, me } = useAuth();
  if (!me?.activeCompany) return <Card><EmptyState icon={ShieldAlert} title="No company selected" description="You are not a member of any active company yet. Ask an administrator for access." /></Card>;
  if (!can(permission)) return <Card><EmptyState icon={ShieldAlert} title="Access restricted" description="Your role does not include access to this page." /></Card>;
  return <>{children}</>;
}

function GateAny({ permissions, children }: { permissions: Permission[]; children: ReactNode }) {
  const { can } = useAuth();
  const first = permissions.find((p) => can(p)) ?? permissions[0]!;
  return <Gate permission={first}>{children}</Gate>;
}

function HelpdeskTicketGate() {
  return <GateAny permissions={['helpdesk.raise', 'helpdesk.manage']}><TicketPage /></GateAny>;
}

function Home() {
  const { can, me } = useAuth();
  if (can('dashboard.read')) return <DashboardPage />;
  if (me?.employeeId) return <Navigate to={`/employees/${me.employeeId}`} replace />;
  return <Gate permission="employee.read"><EmployeesPage /></Gate>;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route element={<RequireAuth><AppShell /></RequireAuth>}>
        <Route index element={<Home />} />
        <Route path="employees" element={<Gate permission="employee.read"><EmployeesPage /></Gate>} />
        <Route path="employees/new" element={<Gate permission="employee.create"><EmployeeFormPage /></Gate>} />
        <Route path="employees/:id" element={<Gate permission="employee.read"><EmployeeDetailPage /></Gate>} />
        <Route path="employees/:id/edit" element={<Gate permission="employee.update"><EmployeeFormPage /></Gate>} />
        <Route path="leave" element={<LeavePage />} />
        <Route path="attendance" element={<AttendancePage />} />
        <Route path="payroll" element={<GateAny permissions={['payroll.read', 'compensation.read']}><PayrollPage /></GateAny>} />
        <Route path="payroll/runs/:id" element={<Gate permission="payroll.read"><PayrollRunPage /></Gate>} />
        <Route path="payroll/settlements/:id" element={<Gate permission="payroll.read"><SettlementPage /></Gate>} />
        <Route path="payslips" element={<Gate permission="payslip.self"><PayslipsPage /></Gate>} />
        <Route path="payslips/:id" element={<PayslipPage />} />
        <Route path="recruitment" element={<GateAny permissions={['recruitment.read', 'recruitment.interview']}><RecruitmentPage /></GateAny>} />
        <Route path="recruitment/requisitions/:id" element={<Gate permission="recruitment.read"><RequisitionPage /></Gate>} />
        <Route path="recruitment/candidates/:id" element={<Gate permission="recruitment.read"><CandidatePage /></Gate>} />
        <Route path="lifecycle" element={<LifecyclePage />} />
        <Route path="lifecycle/:id" element={<ChecklistPage />} />
        <Route path="performance" element={<GateAny permissions={['performance.self', 'performance.review', 'performance.manage']}><PerformancePage /></GateAny>} />
        <Route path="helpdesk" element={<GateAny permissions={['helpdesk.raise', 'helpdesk.manage']}><HelpdeskPage /></GateAny>} />
        <Route path="helpdesk/:id" element={<HelpdeskTicketGate />} />
        <Route path="policies" element={<PoliciesPage />} />
        <Route path="policies/:id" element={<PolicyPage />} />
        <Route path="organization" element={<Gate permission="org.read"><OrganizationPage /></Gate>} />
        <Route path="audit" element={<Gate permission="audit.read"><AuditLogPage /></Gate>} />
        <Route path="privacy" element={<Gate permission="privacy.manage"><PrivacyPage /></Gate>} />
        <Route path="account" element={<AccountPage />} />
        <Route path="users" element={<Gate permission="user.manage"><UsersPage /></Gate>} />
        <Route path="reports" element={<Gate permission="report.export"><ReportsPage /></Gate>} />
        <Route path="assistant" element={<Gate permission="ai.use"><AssistantPage /></Gate>} />
        <Route path="learning" element={<GateAny permissions={['learning.self', 'learning.read', 'learning.manage']}><LearningPage /></GateAny>} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
