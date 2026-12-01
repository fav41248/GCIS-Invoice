import React, { useState, useEffect, useCallback } from 'react';
import { Toaster } from 'react-hot-toast';
import { Routes, Route, Link, useLocation, Navigate } from 'react-router-dom';
import { LayoutDashboard, FileText, FilePlus, Users, Tag, Settings, LogOut, BookOpen, UserCog, ShieldCheck, Bell } from 'lucide-react';
import { useAuth } from './AuthContext';
import { supabase } from './supabase';
import { getWeekInfo } from './lib/dateUtils';
import Dashboard from './pages/Dashboard';
import InvoiceGenerator from './pages/InvoiceGenerator';
import Invoices from './pages/Invoices';
import Clients from './pages/Clients';
import PriceList from './pages/PriceList';
import KnowledgeBank from './pages/KnowledgeBank';
import UsersPage from './pages/Users';
import CompanySettings from './pages/Settings';
import ReceiptView from './pages/ReceiptView';
import InvoiceView from './pages/InvoiceView';
import WeeklyAudit from './pages/WeeklyAudit';
import { OfflineIndicator } from './components/OfflineIndicator';

const Layout = ({ children }: { children: React.ReactNode }) => {
  const { user, isAdmin, isAuditor, isStoreKeeper, logout } = useAuth();
  const location = useLocation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [pendingPayoutCount, setPendingPayoutCount] = useState(0);

  const fetchPendingPayoutCount = useCallback(async () => {
    if (!user || !isAdmin) {
      setPendingPayoutCount(0);
      return;
    }
    try {
      const [{ data: invData }, { data: usersData }] = await Promise.all([
        supabase
          .from('invoices')
          .select('id, created_by, issue_date, created_at, status, audit_status, profit_status')
          .eq('status', 'paid')
          .or('audit_status.eq.cleared,profit_status.eq.cleared'),
        supabase.from('users').select('username, role')
      ]);

      const salesRepSet = new Set<string>();
      (usersData || []).forEach((u: any) => {
        if (u.role === 'sales_rep' && u.username) {
          salesRepSet.add(u.username.toLowerCase());
        }
      });

      const pendingAgentWeeks = new Set<string>();
      (invData || []).forEach((inv: any) => {
        const profitStatus = inv.profit_status || '';
        if (profitStatus === 'paid' || profitStatus === 'confirmed' || profitStatus === 'salaried_staff') return;
        const repKey = (inv.created_by || '').toLowerCase();
        if (!repKey || salesRepSet.has(repKey)) return;
        const invDate = inv.issue_date || (inv.created_at ? String(inv.created_at).slice(0, 10) : '');
        const weekKey = getWeekInfo(invDate || new Date()).weekKey;
        pendingAgentWeeks.add(`${weekKey}__${repKey}`);
      });

      setPendingPayoutCount(pendingAgentWeeks.size);
    } catch {
      // Non-blocking background check
    }
  }, [user, isAdmin]);

  useEffect(() => {
    if (!user || !isAdmin) return;
    fetchPendingPayoutCount();
    const interval = setInterval(fetchPendingPayoutCount, 30000);
    const onRefresh = () => fetchPendingPayoutCount();
    window.addEventListener('gcis-audit-updated', onRefresh);
    window.addEventListener('focus', onRefresh);
    return () => {
      clearInterval(interval);
      window.removeEventListener('gcis-audit-updated', onRefresh);
      window.removeEventListener('focus', onRefresh);
    };
  }, [user, isAdmin, location.pathname, fetchPendingPayoutCount]);
  
  const navItems = isStoreKeeper ? [
    { name: 'Price List', path: '/price-list', icon: Tag }
  ] : [
    { name: 'Dashboard', path: '/', icon: LayoutDashboard },
    ...(!isAuditor ? [
      { name: 'New Invoice', path: '/generator', icon: FilePlus },
      { name: 'Clients', path: '/clients', icon: Users },
      { name: 'Price List', path: '/price-list', icon: Tag }
    ] : []),
    { name: 'Invoices', path: '/invoices', icon: FileText },
    ...(isAdmin ? [{ name: 'Knowledge Bank', path: '/knowledge', icon: BookOpen }] : []),
    ...(isAdmin ? [
      { name: 'Sales Team (Reps & Agents)', path: '/users', icon: UserCog }
    ] : []),
    ...(isAuditor ? [
      { name: 'Weekly Audit & Payouts', path: '/audit', icon: ShieldCheck }
    ] : []),
    ...(isAdmin ? [
      { name: 'Weekly Audit & Payouts', path: '/audit', icon: ShieldCheck },
      { name: 'Settings', path: '/settings', icon: Settings }
    ] : []),
  ];

  // Close mobile menu on route change
  React.useEffect(() => {
    setIsMobileMenuOpen(false);
  }, [location.pathname]);

  return (
    <div className="flex h-screen print:h-auto bg-[#F8F9FA] print:bg-white text-[#212529] font-sans overflow-hidden flex-col md:flex-row">
      <OfflineIndicator />
            
      {/* Mobile Top Bar */}
      <div className="md:hidden bg-[#0F5132] text-white p-4 flex justify-between items-center shrink-0 print:hidden z-20 shadow-md">
        <div className='flex items-center gap-3'>
          <div className='bg-white p-1 rounded shrink-0'>
            <img src="https://res.cloudinary.com/duwpkzkg1/image/upload/Green_Collar_qf1snd.png" alt="Green Collar Logo" className='w-6 h-6 object-contain rounded-sm' />
          </div>
          <h1 className='text-base font-bold tracking-tight'>GCIS Portal</h1>
        </div>
        <div className="flex items-center gap-2">
          {isAdmin && pendingPayoutCount > 0 && (
            <Link
              to="/audit"
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-amber-400 text-[#0F5132] rounded-md text-xs font-black shadow-sm animate-pulse"
              title="Sales agents cleared by Auditor awaiting payment"
            >
              <Bell className="w-3.5 h-3.5" />
              <span>{pendingPayoutCount} Ready</span>
            </Link>
          )}
          <button 
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            className="p-2 bg-white/10 rounded-md hover:bg-white/20 transition-colors"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={isMobileMenuOpen ? "M6 18L18 6M6 6l12 12" : "M4 6h16M4 12h16M4 18h16"} />
            </svg>
          </button>
        </div>
      </div>

      {/* Sidebar Overlay (Mobile) */}
      {isMobileMenuOpen && (
        <div 
          className="fixed inset-0 bg-black/50 z-10 md:hidden" 
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside className={`
        fixed md:static inset-y-0 left-0 z-20
        w-64 bg-[#0F5132] text-white flex flex-col print:hidden shrink-0 shadow-2xl md:shadow-none
        transition-transform duration-300 ease-in-out
        ${isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'}
      `}>
        <div className="p-6 border-b border-[#198754] hidden md:block">
           <div className='flex items-center gap-3'>
            <div className='bg-white p-1 rounded shrink-0'>
              <img src="https://res.cloudinary.com/duwpkzkg1/image/upload/Green_Collar_qf1snd.png" alt="Green Collar Logo" className='w-8 h-8 object-contain rounded-sm' />
            </div>
            <h1 className='text-lg font-bold tracking-tight leading-tight'>Admin Portal</h1>
          </div>
        </div>

        <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const showPayoutBadge = isAdmin && item.path === '/audit' && pendingPayoutCount > 0;
            return (
              <Link
                key={item.path}
                to={item.path}
                className={`flex items-center justify-between gap-2 px-4 py-3 rounded-lg text-sm font-medium transition-colors ${location.pathname === item.path ? 'bg-[#198754] text-white' : 'text-[#D1E7DD] hover:bg-[#198754]/50 hover:text-white'}`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <item.icon className="w-5 h-5 shrink-0" />
                  <span className="truncate">{item.name}</span>
                </span>
                {showPayoutBadge && (
                  <span
                    className="ml-auto shrink-0 px-2 py-0.5 bg-amber-400 text-[#0F5132] text-[11px] font-black rounded-full shadow-xs animate-pulse"
                    title={`${pendingPayoutCount} cleared payout(s) awaiting Admin payment`}
                  >
                    {pendingPayoutCount}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#198754]">
          <div className="flex items-center gap-3 mb-4 px-2">
            <div className="w-8 h-8 bg-white/20 rounded-full flex items-center justify-center text-xs font-bold shrink-0">
              {(user?.username?.[0] || user?.name?.[0] || 'U').toUpperCase()}
            </div>
            <div className="flex-1 min-w-0">
               <p className="text-sm font-medium truncate">{user?.name || user?.username || 'User'}</p>
               <p className="text-xs text-[#D1E7DD]">@{user?.username || 'user'}</p>
            </div>
          </div>
          <button onClick={logout} className="flex items-center gap-3 w-full px-4 py-2 text-sm text-[#D1E7DD] hover:text-white hover:bg-[#198754]/50 rounded-lg transition-colors">
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </aside>

      <main className="flex-1 overflow-auto print:overflow-visible relative flex flex-col">
         {children}
      </main>
    </div>
  );
};

export default function App() {
  const { user, loading, login, isStoreKeeper, isAuditor } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setIsLoggingIn(true);
    try {
      await login(username, password);
    } catch (err: any) {
      setAuthError(err.message || 'Invalid credentials.');
    } finally {
      setIsLoggingIn(false);
    }
  };

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#F8F9FA]">
        <div className="flex flex-col items-center gap-3">
          <div className="w-9 h-9 border-4 border-[#198754] border-t-transparent rounded-full animate-spin"></div>
          <p className="text-sm font-semibold text-gray-700">Loading Portal...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#F8F9FA] p-4">
         <div className="bg-white p-8 rounded-xl shadow-md max-w-md w-full border border-gray-100 text-center">
            <div className='w-16 h-16 mx-auto mb-6 bg-white p-1 rounded-lg border border-gray-100 shadow-sm'>
              <img src="https://res.cloudinary.com/duwpkzkg1/image/upload/Green_Collar_qf1snd.png" alt="Green Collar Logo" className='w-full h-full object-contain' />
            </div>
            <h1 className="text-2xl font-bold mb-2">GCIS Portal Login</h1>
            <p className="text-gray-500 mb-8 text-sm">Sign in to access the invoice generator.</p>
            
            {authError && <div className="bg-red-50 text-red-600 p-3 rounded-lg text-sm mb-4 border border-red-100">{authError}</div>}

            <form onSubmit={handleEmailLogin} className="space-y-4 mb-6 text-left">
              <div>
                <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Username</label>
                <input 
                  type="text" 
                  required 
                  className="w-full border border-gray-300 rounded p-2 text-sm focus:ring-2 focus:ring-[#198754] outline-none"
                  value={username} 
                  onChange={e => setUsername(e.target.value)} 
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-500 uppercase mb-1">PIN / Password</label>
                <input 
                  type="password" 
                  required 
                  className="w-full border border-gray-300 rounded p-2 text-sm focus:ring-2 focus:ring-[#198754] outline-none"
                  value={password} 
                  onChange={e => setPassword(e.target.value)} 
                />
              </div>
              <button 
                type="submit" 
                disabled={isLoggingIn}
                className="w-full bg-[#198754] text-white py-2.5 rounded-lg font-bold hover:bg-[#0F5132] transition-colors mt-2"
              >
                {isLoggingIn ? 'Signing in...' : 'Sign In'}
              </button>
            </form>
         </div>
      </div>
    );
  }

  return (
    <Layout>
      <Routes>
        <Route path="/" element={isStoreKeeper ? <Navigate to="/price-list" replace /> : isAuditor ? <Navigate to="/audit" replace /> : <Dashboard />} />
        <Route path="/generator" element={isStoreKeeper ? <Navigate to="/price-list" replace /> : isAuditor ? <Navigate to="/audit" replace /> : <InvoiceGenerator />} />
        <Route path="/invoices" element={isStoreKeeper ? <Navigate to="/price-list" replace /> : <Invoices />} />
        <Route path="/clients" element={isStoreKeeper ? <Navigate to="/price-list" replace /> : isAuditor ? <Navigate to="/audit" replace /> : <Clients />} />
        <Route path="/price-list" element={isAuditor ? <Navigate to="/audit" replace /> : <PriceList />} />
        <Route path="/knowledge" element={isStoreKeeper ? <Navigate to="/price-list" replace /> : isAuditor ? <Navigate to="/audit" replace /> : <KnowledgeBank />} />
        <Route path="/users" element={isStoreKeeper ? <Navigate to="/price-list" replace /> : <UsersPage />} />
        <Route path="/audit" element={isStoreKeeper ? <Navigate to="/price-list" replace /> : <WeeklyAudit />} />
        <Route path="/settings" element={isStoreKeeper ? <Navigate to="/price-list" replace /> : isAuditor ? <Navigate to="/audit" replace /> : <CompanySettings />} />
        <Route path="/receipt/:id" element={<ReceiptView />} />
        <Route path="/invoice/:id" element={<InvoiceView />} />
        <Route path="*" element={<Navigate to={isStoreKeeper ? "/price-list" : isAuditor ? "/audit" : "/"} replace />} />
      </Routes>
      <Toaster position="bottom-right" />
    </Layout>
  );
}
