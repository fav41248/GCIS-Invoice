import React, { useEffect, useState, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { 
  ShieldCheck, 
  CheckCircle2, 
  Clock, 
  AlertTriangle, 
  FileText, 
  ChevronLeft, 
  ChevronRight, 
  Calendar, 
  DollarSign, 
  Download, 
  Check, 
  X, 
  Eye, 
  ExternalLink,
  UserCheck,
  CreditCard,
  Search,
  Filter,
  Bell,
  ArrowRight
} from 'lucide-react';
import { supabase } from '../supabase';
import { useAuth } from '../AuthContext';
import toast from 'react-hot-toast';
import { getWeekInfo, getWeekInfoFromWeekKey, shiftWeek, getRecentWeeksList, isDateInWeek, WeekInfo } from '../lib/dateUtils';
import { exportToCSV } from '../lib/utils';
import { ProofViewerModal } from '../components/ProofViewerModal';

export default function WeeklyAudit() {
  const { user, isAdmin, isAuditor } = useAuth();
  const [searchParams] = useSearchParams();

  // Per-invoice criteria helpers
  const isInvoicePaid = (inv: any): boolean => (inv?.status || '').toLowerCase() === 'paid';
  const hasInvoiceProof = (inv: any): boolean => Boolean(inv?.proofOfPayment && String(inv.proofOfPayment).trim().length > 0);
  const isInvoiceQualifying = (inv: any): boolean => isInvoicePaid(inv) && hasInvoiceProof(inv);

  const isInvoiceCommissionPaid = (inv: any): boolean => {
    if (!inv) return false;
    if (inv.profitStatus === 'paid') return true;
    if (inv.profitStatus === 'confirmed') {
      const invDate = inv.issueDate || (inv.createdAt ? inv.createdAt.slice(0, 10) : '');
      if (invDate && weeklyAudits) {
        try {
          const weekKey = getWeekInfo(invDate).weekKey;
          const auditDoc = weeklyAudits[`audit_${weekKey}`];
          if (auditDoc) {
            if (auditDoc.status === 'commission_paid' || auditDoc.commissionStatus === 'paid') return true;
            const repKey = inv.createdBy;
            if (repKey && auditDoc.reps?.[repKey]) {
              const repAudit = auditDoc.reps[repKey];
              if (repAudit.commissionStatus === 'paid' || repAudit.status === 'commission_paid') return true;
            }
          }
        } catch {}
      }
      return false;
    }
    return false;
  };

  const isInvoiceCleared = (inv: any): boolean => {
    if (!inv) return false;
    if (inv.auditStatus === 'cleared' || inv.profitStatus === 'cleared' || inv.profitStatus === 'paid') {
      return true;
    }
    if (inv.profitStatus === 'confirmed') {
      const invDate = inv.issueDate || (inv.createdAt ? inv.createdAt.slice(0, 10) : '');
      if (invDate && weeklyAudits) {
        try {
          const weekKey = getWeekInfo(invDate).weekKey;
          const auditDoc = weeklyAudits[`audit_${weekKey}`];
          if (auditDoc) {
            if (auditDoc.status === 'cleared' || auditDoc.status === 'commission_paid') return true;
            const repKey = inv.createdBy;
            if (repKey && auditDoc.reps?.[repKey]) {
              const repAudit = auditDoc.reps[repKey];
              if (repAudit.status === 'cleared' || repAudit.status === 'commission_paid' || repAudit.clearedAt) return true;
              if (Array.isArray(repAudit.clearedInvoiceIds) && repAudit.clearedInvoiceIds.includes(inv.id)) return true;
            }
          }
        } catch {}
      }
      return false;
    }
    return false;
  };
  
  // Current selected week (supports deep link ?week=YYYY-Www)
  const [selectedWeek, setSelectedWeek] = useState<WeekInfo>(() => {
    const weekParam = searchParams.get('week');
    if (weekParam) {
      const parsed = getWeekInfoFromWeekKey(weekParam);
      if (parsed) return parsed;
    }
    return getWeekInfo();
  });
  const [selectedRep, setSelectedRep] = useState<string>(() => searchParams.get('rep') || 'all');
  const [searchTerm, setSearchTerm] = useState('');

  // Sync when URL query params change (e.g., clicking a cleared agent from Dashboard)
  useEffect(() => {
    const weekParam = searchParams.get('week');
    const repParam = searchParams.get('rep');
    if (weekParam) {
      const parsed = getWeekInfoFromWeekKey(weekParam);
      if (parsed) setSelectedWeek(parsed);
    }
    if (repParam) {
      setSelectedRep(repParam);
    }
  }, [searchParams]);

  // Data states
  const [invoices, setInvoices] = useState<any[]>([]);
  const [weeklyAudits, setWeeklyAudits] = useState<Record<string, any>>({});
  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  // Action Target state: specific sales rep object or 'all'
  const [selectedRepForAction, setSelectedRepForAction] = useState<any>(null);

  // Auditor Clear Modal state
  const [showClearModal, setShowClearModal] = useState(false);
  const [auditorNote, setAuditorNote] = useState('');
  const [isClearing, setIsClearing] = useState(false);

  // Admin Payout Modal state
  const [showPayoutModal, setShowPayoutModal] = useState(false);
  const [payoutRefNote, setPayoutRefNote] = useState('');
  const [isPayingCommission, setIsPayingCommission] = useState(false);

  // Proof viewer modal
  const [viewingProof, setViewingProof] = useState<any>(null);

  // Recent weeks for dropdown (always includes currently selectedWeek if older)
  const recentWeeks = useMemo(() => {
    const list = getRecentWeeksList(20);
    if (!list.some(w => w.weekKey === selectedWeek.weekKey)) {
      return [selectedWeek, ...list];
    }
    return list;
  }, [selectedWeek]);

  // 1. Fetch invoices from Supabase (Auditors strictly only load paid invoices)
  useEffect(() => {
    if (!user) return;
    const fetchInvoices = async () => {
      try {
        let query = supabase.from('invoices').select('*').order('created_at', { ascending: false });
        if (isAuditor) {
          query = query.eq('status', 'paid');
        }
        const { data, error } = await query;
        if (error) throw error;
        const formatted = (data || []).map((inv: any) => ({
          id: inv.id,
          invoiceNumber: inv.invoice_number,
          clientName: inv.client_name,
          clientAddress: inv.client_address,
          clientEmail: inv.client_email,
          clientPhone: inv.client_phone,
          items: inv.items,
          subtotal: Number(inv.subtotal || 0),
          vatRate: Number(inv.vat_rate || 0),
          vatAmount: Number(inv.vat_amount || 0),
          grandTotal: Number(inv.grand_total || 0),
          wholesaleTotal: Number(inv.wholesale_total || 0),
          profitTotal: Number(inv.profit_total || 0),
          currency: inv.currency,
          status: inv.status,
          profitStatus: inv.profit_status,
          proofOfPayment: inv.proof_of_payment,
          proofOfPaymentId: inv.proof_of_payment_id,
          proofOfPaymentName: inv.proof_of_payment_name,
          proofNote: inv.proof_note,
          auditStatus: inv.audit_status,
          auditorVerified: inv.auditor_verified,
          createdBy: inv.created_by,
          createdByEmail: inv.created_by_email,
          issueDate: inv.issue_date,
          dueDate: inv.due_date,
          createdAt: inv.created_at
        }));
        setInvoices(formatted);
      } catch (err) {
        console.warn("Error loading invoices from Supabase:", err);
      } finally {
        setLoading(false);
      }
    };
    fetchInvoices();
  }, [user, isAuditor]);

  // 2. Fetch weekly_audits from Supabase
  useEffect(() => {
    if (!user) return;
    const fetchAudits = async () => {
      try {
        const { data, error } = await supabase.from('weekly_audits').select('*');
        if (error) throw error;
        const auditsMap: Record<string, any> = {};
        (data || []).forEach(d => {
          auditsMap[d.week_key] = { id: d.week_key, ...d };
        });
        setWeeklyAudits(auditsMap);
      } catch (err) {
        console.warn("Error loading audits from Supabase:", err);
      }
    };
    fetchAudits();
  }, [user]);

  // 3. Load sales reps & agents from Supabase
  useEffect(() => {
    const fetchUsers = async () => {
      try {
        const { data, error } = await supabase.from('users').select('*');
        if (error) throw error;
        let uList = (data || []).map((u: any) => ({
          id: u.id,
          name: u.name,
          username: u.username,
          role: u.role,
          pricingTier: u.pricing_tier
        }));
        if (isAuditor) {
          setUsers(uList.filter((u: any) => u.role !== 'sales_rep' && u.role !== 'admin' && u.role !== 'auditor'));
        } else {
          setUsers(uList.filter((u: any) => u.role !== 'admin' && u.role !== 'auditor'));
        }
      } catch (err) {
        console.warn("Error fetching users from Supabase:", err);
      }
    };
    fetchUsers();
  }, [isAuditor]);

  const userMap = useMemo(() => {
    const map: Record<string, any> = {};
    users.forEach(u => {
      if (u.username) map[u.username.toLowerCase()] = u;
    });
    return map;
  }, [users]);

  // 1. All invoices in this week regardless of rep filter
  const allWeekInvoices = useMemo(() => {
    return invoices.filter(inv => {
      const invDate = inv.issueDate || (inv.createdAt ? inv.createdAt.slice(0, 10) : '');
      if (!isDateInWeek(invDate, selectedWeek)) return false;

      // Auditor rules:
      // 1. Should NOT see invoices that are unpaid (only paid invoices)
      // 2. Should NOT have access to invoices of sales reps (only sales agents)
      if (isAuditor) {
        const isPaid = (inv.status || '').toLowerCase() === 'paid';
        if (!isPaid) return false;

        const creatorKey = (inv.createdBy || '').toLowerCase();
        const creatorInfo = userMap[creatorKey];
        const isRep = inv.repCategory === 'sales_rep' || creatorInfo?.role === 'sales_rep' || inv.profitStatus === 'salaried_staff';
        if (isRep) return false;
      }

      return true;
    });
  }, [invoices, selectedWeek, isAuditor, userMap]);

  // 2. Invoices filtered for table display (by selected rep & search)
  const weekInvoices = useMemo(() => {
    return allWeekInvoices.filter(inv => {
      if (selectedRep !== 'all' && inv.createdBy !== selectedRep) {
        return false;
      }
      if (searchTerm.trim()) {
        const term = searchTerm.toLowerCase();
        const num = (inv.invoiceNumber || '').toLowerCase();
        const client = (inv.clientName || '').toLowerCase();
        const rep = (inv.createdBy || '').toLowerCase();
        return num.includes(term) || client.includes(term) || rep.includes(term);
      }
      return true;
    }).sort((a, b) => (b.issueDate || '').localeCompare(a.issueDate || ''));
  }, [allWeekInvoices, selectedRep, searchTerm]);

  // Compute weekly aggregates across all week's invoices
  const totalSales = useMemo(() => {
    return allWeekInvoices.reduce((sum, inv) => sum + Number(inv.grandTotal || 0), 0);
  }, [allWeekInvoices]);

  const totalWholesale = useMemo(() => {
    return allWeekInvoices.reduce((sum, inv) => sum + Number(inv.wholesaleTotal || 0), 0);
  }, [allWeekInvoices]);

  const totalCommission = useMemo(() => {
    return allWeekInvoices.reduce((sum, inv) => sum + Number(inv.profitTotal || 0), 0);
  }, [allWeekInvoices]);

  const paidInvoicesCount = useMemo(() => {
    return allWeekInvoices.filter(inv => inv.status === 'paid').length;
  }, [allWeekInvoices]);

  const proofUploadedCount = useMemo(() => {
    return allWeekInvoices.filter(inv => inv.proofOfPayment && inv.proofOfPayment.length > 0).length;
  }, [allWeekInvoices]);

  // Current audit record for this week
  const auditDocId = `audit_${selectedWeek.weekKey}`;
  const currentAudit = weeklyAudits[auditDocId];

  // Cross-week Admin Notification Queue: ALL sales agents cleared by Auditor who have unpaid cleared commission
  const adminPendingPayoutQueue = useMemo(() => {
    if (!isAdmin) return [];
    const groups: Record<string, {
      key: string;
      weekKey: string;
      weekInfo: WeekInfo;
      username: string;
      name: string;
      clearedInvoiceCount: number;
      unpaidClearedCommission: number;
      clearedBy: string;
      clearedAt?: string;
      auditorNote?: string;
    }> = {};

    invoices.forEach(inv => {
      if (!isInvoicePaid(inv) || !isInvoiceCleared(inv) || isInvoiceCommissionPaid(inv)) return;
      if (inv.profitStatus === 'salaried_staff') return;
      const repKey = inv.createdBy || 'Unknown';
      const foundUser = users.find(u => u.username === repKey);
      if (foundUser?.role === 'sales_rep') return;

      const invDate = inv.issueDate || (inv.createdAt ? inv.createdAt.slice(0, 10) : '');
      const weekInfo = getWeekInfo(invDate || new Date());
      const groupKey = `${weekInfo.weekKey}__${repKey}`;
      const auditDoc = weeklyAudits[`audit_${weekInfo.weekKey}`];
      const repAudit = auditDoc?.reps?.[repKey];

      if (!groups[groupKey]) {
        groups[groupKey] = {
          key: groupKey,
          weekKey: weekInfo.weekKey,
          weekInfo,
          username: repKey,
          name: foundUser?.name || repAudit?.name || inv.createdByEmail || repKey,
          clearedInvoiceCount: 0,
          unpaidClearedCommission: 0,
          clearedBy: repAudit?.clearedBy || auditDoc?.clearedBy || 'Auditor',
          clearedAt: repAudit?.clearedAt || auditDoc?.updated_at,
          auditorNote: repAudit?.auditorNote || auditDoc?.auditor_note || ''
        };
      }
      groups[groupKey].clearedInvoiceCount += 1;
      groups[groupKey].unpaidClearedCommission += Number(inv.profitTotal || 0);
    });

    return Object.values(groups).sort((a, b) => {
      // Most recently cleared first, then by weekKey desc
      if (a.clearedAt && b.clearedAt) return b.clearedAt.localeCompare(a.clearedAt);
      return b.weekKey.localeCompare(a.weekKey);
    });
  }, [isAdmin, invoices, users, weeklyAudits]);

  const totalPendingPayoutAcrossAllWeeks = useMemo(
    () => adminPendingPayoutQueue.reduce((sum, item) => sum + item.unpaidClearedCommission, 0),
    [adminPendingPayoutQueue]
  );

  const currentWeekPendingPayouts = useMemo(() => {
    return adminPendingPayoutQueue.filter(item => item.weekKey === selectedWeek.weekKey);
  }, [adminPendingPayoutQueue, selectedWeek]);

  const otherWeeksPendingPayouts = useMemo(() => {
    return adminPendingPayoutQueue.filter(item => item.weekKey !== selectedWeek.weekKey);
  }, [adminPendingPayoutQueue, selectedWeek]);

  // Rep commission breakdown enriched with per-invoice partial clearance & payout metrics
  const repCommissionBreakdown = useMemo(() => {
    const map: Record<string, {
      username: string;
      name: string;
      isSalesRep: boolean;
      pricingTier: string;
      count: number;
      qualifyingCount: number;
      pendingQualifyingCount: number;
      clearedCount: number;
      clearedUnpaidCount: number;
      paidCommissionCount: number;
      notMeetingCriteriaCount: number;
      missingProofCount: number;
      unpaidClientCount: number;
      totalSales: number;
      wholesale: number;
      commission: number;
      qualifyingCommission: number;
      pendingQualifyingCommission: number;
      clearedCommission: number;
      clearedUnpaidCommission: number;
      paidCommission: number;
      proofsCount: number;
      verifiedCount: number;
      isCleared: boolean;
      isFullyCleared: boolean;
      hasPendingQualifying: boolean;
      clearedAt?: string;
      clearedBy?: string;
      auditorNote?: string;
      isCommissionPaid: boolean;
      hasUnpaidClearedCommission: boolean;
      commissionPaidAt?: string;
      commissionPaidBy?: string;
      commissionPaidNote?: string;
    }> = {};

    allWeekInvoices.forEach(inv => {
      const repKey = inv.createdBy || 'Unknown';
      if (!map[repKey]) {
        const foundUser = users.find(u => u.username === repKey);
        const isRepStaff = foundUser?.role === 'sales_rep' || inv.repCategory === 'sales_rep' || inv.profitStatus === 'salaried_staff';
        const pricingTier = foundUser?.pricingTier || inv.pricingTier || 'bronze';
        const repAudit = currentAudit?.reps?.[repKey];

        map[repKey] = {
          username: repKey,
          name: foundUser?.name || inv.createdByEmail || repKey,
          isSalesRep: isRepStaff,
          pricingTier,
          count: 0,
          qualifyingCount: 0,
          pendingQualifyingCount: 0,
          clearedCount: 0,
          clearedUnpaidCount: 0,
          paidCommissionCount: 0,
          notMeetingCriteriaCount: 0,
          missingProofCount: 0,
          unpaidClientCount: 0,
          totalSales: 0,
          wholesale: 0,
          commission: 0,
          qualifyingCommission: 0,
          pendingQualifyingCommission: 0,
          clearedCommission: 0,
          clearedUnpaidCommission: 0,
          paidCommission: 0,
          proofsCount: 0,
          verifiedCount: 0,
          isCleared: false,
          isFullyCleared: false,
          hasPendingQualifying: false,
          clearedAt: repAudit?.clearedAt || currentAudit?.clearedAt,
          clearedBy: repAudit?.clearedBy || currentAudit?.clearedBy,
          auditorNote: repAudit?.auditorNote || currentAudit?.auditorNote,
          isCommissionPaid: false,
          hasUnpaidClearedCommission: false,
          commissionPaidAt: repAudit?.commissionPaidAt || currentAudit?.commissionPaidAt,
          commissionPaidBy: repAudit?.commissionPaidBy || currentAudit?.commissionPaidBy,
          commissionPaidNote: repAudit?.commissionPaidNote || currentAudit?.commissionPaidNote
        };
      }

      const entry = map[repKey];
      const comm = entry.isSalesRep ? 0 : Number(inv.profitTotal || 0);
      const paidByClient = isInvoicePaid(inv);
      const hasProof = hasInvoiceProof(inv);
      const qualifies = paidByClient && hasProof;
      const cleared = isInvoiceCleared(inv);
      const commPaid = isInvoiceCommissionPaid(inv);

      entry.count += 1;
      entry.totalSales += Number(inv.grandTotal || 0);
      if (!entry.isSalesRep) {
        entry.wholesale += Number(inv.wholesaleTotal || 0);
        entry.commission += comm;
      }
      if (hasProof) entry.proofsCount += 1;
      if (inv.auditorVerified) entry.verifiedCount += 1;

      if (!paidByClient) {
        entry.unpaidClientCount += 1;
        entry.notMeetingCriteriaCount += 1;
      } else if (!hasProof) {
        entry.missingProofCount += 1;
        entry.notMeetingCriteriaCount += 1;
      }

      if (qualifies) {
        entry.qualifyingCount += 1;
        entry.qualifyingCommission += comm;
        if (!cleared) {
          entry.pendingQualifyingCount += 1;
          entry.pendingQualifyingCommission += comm;
        }
      }

      if (cleared) {
        entry.clearedCount += 1;
        entry.clearedCommission += comm;
        if (commPaid) {
          entry.paidCommissionCount += 1;
          entry.paidCommission += comm;
        } else {
          entry.clearedUnpaidCount += 1;
          entry.clearedUnpaidCommission += comm;
        }
      }
    });

    Object.values(map).forEach(entry => {
      entry.isCleared = entry.clearedCount > 0;
      entry.isFullyCleared = entry.count > 0 && entry.clearedCount === entry.count;
      entry.hasPendingQualifying = entry.pendingQualifyingCount > 0;
      entry.hasUnpaidClearedCommission = !entry.isSalesRep && entry.clearedUnpaidCount > 0;
      entry.isCommissionPaid = entry.clearedCount > 0 && entry.clearedUnpaidCount === 0 && (entry.isSalesRep || entry.paidCommissionCount === entry.clearedCount);
    });

    return Object.values(map).sort((a, b) => {
      // Put agents awaiting payment or awaiting clearance at the top
      if (a.hasUnpaidClearedCommission !== b.hasUnpaidClearedCommission) {
        return a.hasUnpaidClearedCommission ? -1 : 1;
      }
      if (a.hasPendingQualifying !== b.hasPendingQualifying) {
        return a.hasPendingQualifying ? -1 : 1;
      }
      return b.commission - a.commission;
    });
  }, [allWeekInvoices, users, currentAudit]);

  // Aggregate user clearance & payout counts
  const clearedRepsCount = repCommissionBreakdown.filter(r => r.isCleared).length;
  const fullyClearedRepsCount = repCommissionBreakdown.filter(r => r.isFullyCleared).length;
  const paidRepsCount = repCommissionBreakdown.filter(r => r.isCommissionPaid).length;
  const repsReadyForPayoutCount = repCommissionBreakdown.filter(r => r.hasUnpaidClearedCommission).length;
  const repsWithPendingQualifyingCount = repCommissionBreakdown.filter(r => r.hasPendingQualifying).length;
  const totalRepsCount = repCommissionBreakdown.length;

  const totalPendingQualifyingInvoices = repCommissionBreakdown.reduce((s, r) => s + r.pendingQualifyingCount, 0);
  const totalPendingQualifyingCommission = repCommissionBreakdown.reduce((s, r) => s + r.pendingQualifyingCommission, 0);
  const totalClearedInvoicesInWeek = repCommissionBreakdown.reduce((s, r) => s + r.clearedCount, 0);
  const totalNotMeetingCriteriaInWeek = repCommissionBreakdown.reduce((s, r) => s + r.notMeetingCriteriaCount, 0);

  const isFullyCleared = totalRepsCount > 0 && fullyClearedRepsCount === totalRepsCount;
  const isPartiallyCleared = clearedRepsCount > 0 && !isFullyCleared;
  const isFullyCommissionPaid = totalRepsCount > 0 && paidRepsCount === totalRepsCount && isFullyCleared;

  const isCleared = isFullyCleared;
  const isCommissionPaid = isFullyCommissionPaid;

  const clearedUnpaidCommission = repCommissionBreakdown
    .filter(r => r.hasUnpaidClearedCommission)
    .reduce((sum, r) => sum + r.clearedUnpaidCommission, 0);

  const clearedUnpaidInvoicesCount = repCommissionBreakdown
    .filter(r => r.hasUnpaidClearedCommission)
    .reduce((sum, r) => sum + r.clearedUnpaidCount, 0);

  // Toggle invoice individual verification match by auditor
  const handleToggleInvoiceVerified = async (inv: any) => {
    if (!isAuditor && !isAdmin) return;

    if (isAuditor) {
      if (!isInvoicePaid(inv)) {
        toast.error("Auditor cannot verify an unpaid invoice.");
        return;
      }
      if (!hasInvoiceProof(inv)) {
        toast.error("Auditor cannot verify an invoice without visible proof of payment.");
        return;
      }
    }

    try {
      const newVerified = !inv.auditorVerified;
      const auditorName = user?.name || user?.username || 'Auditor';
      
      const { error } = await supabase.from('invoices').update({
        auditor_verified: newVerified
      }).eq('id', inv.id);
      if (error) throw error;

      setInvoices(prev => prev.map(item => item.id === inv.id ? { ...item, auditorVerified: newVerified } : item));

      if (viewingProof?.id === inv.id) {
        setViewingProof({ 
          ...viewingProof, 
          auditorVerified: newVerified, 
          auditorVerifiedBy: newVerified ? auditorName : '', 
          proofLocked: newVerified 
        });
      }
      toast.success(newVerified ? `Invoice ${inv.invoiceNumber} verified by Auditor` : `Verification removed`);
    } catch (err: any) {
      toast.error('Failed to update verification: ' + (err.message || 'Error'));
    }
  };

  // Quick helper: Auditor mark all qualifying week invoices as verified match
  const handleVerifyAllMatches = async () => {
    if (!isAuditor && !isAdmin) return;
    try {
      const toUpdate = weekInvoices.filter(i => {
        if (i.auditorVerified) return false;
        return isInvoiceQualifying(i);
      });

      if (toUpdate.length === 0) {
        toast.error("No unverified paid invoices with visible payment proof found to verify.");
        return;
      }

      const idsToUpdate = toUpdate.map(inv => inv.id);
      const { error } = await supabase.from('invoices').update({
        auditor_verified: true
      }).in('id', idsToUpdate);
      if (error) throw error;

      setInvoices(prev => prev.map(item => idsToUpdate.includes(item.id) ? { ...item, auditorVerified: true } : item));
      toast.success(`All ${toUpdate.length} qualifying invoice(s) marked as Match Verified!`);
    } catch (err: any) {
      toast.error('Failed to verify all: ' + (err.message || 'Error'));
    }
  };

  // Non-blocking criteria check: invoices failing criteria NEVER block/delay qualifying invoices.
  // Also strictly operates on allWeekInvoices so unpaid invoices are never exposed to the auditor.
  const getRepClearanceStatus = (repKey: string) => {
    const repInvs = allWeekInvoices.filter(inv => (inv.createdBy || '').toLowerCase() === repKey.toLowerCase());
    const qualifyingInvoices = repInvs.filter(isInvoiceQualifying);
    const pendingQualifyingInvoices = qualifyingInvoices.filter(i => !isInvoiceCleared(i));
    const alreadyClearedInvoices = repInvs.filter(isInvoiceCleared);
    const missingProofInvoices = repInvs.filter(i => isInvoicePaid(i) && !hasInvoiceProof(i));
    const unpaidClientInvoices = isAuditor ? [] : repInvs.filter(i => !isInvoicePaid(i));
    const skippedCount = missingProofInvoices.length + unpaidClientInvoices.length;

    const canClear = pendingQualifyingInvoices.length > 0 || alreadyClearedInvoices.length > 0;
    const hasNewToClear = pendingQualifyingInvoices.length > 0;

    let reason = '';
    if (repInvs.length === 0) {
      reason = 'No invoices found for this sales agent in this week.';
    } else if (qualifyingInvoices.length === 0) {
      reason = isAuditor
        ? `None of the ${repInvs.length} paid invoice(s) have visible proof of payment attached yet.`
        : `None of the ${repInvs.length} invoice(s) meet clearance criteria (must be paid with visible proof of payment).`;
    }

    return {
      totalCount: repInvs.length,
      qualifyingCount: qualifyingInvoices.length,
      pendingQualifyingCount: pendingQualifyingInvoices.length,
      alreadyClearedCount: alreadyClearedInvoices.length,
      missingProofCount: missingProofInvoices.length,
      unpaidCount: unpaidClientInvoices.length,
      skippedCount,
      hasNewToClear,
      canClear,
      reason
    };
  };

  const getClearanceEligibility = (target: any) => {
    if (!target) {
      return {
        canClear: false,
        hasNewToClear: false,
        qualifyingCount: 0,
        pendingQualifyingCount: 0,
        alreadyClearedCount: 0,
        skippedCount: 0,
        reason: 'No sales agent selected.'
      };
    }

    if (target === 'all') {
      if (repCommissionBreakdown.length === 0) {
        return {
          canClear: false,
          hasNewToClear: false,
          qualifyingCount: 0,
          pendingQualifyingCount: 0,
          alreadyClearedCount: 0,
          skippedCount: 0,
          reason: 'No active sales agents for this week.'
        };
      }
      const statuses = repCommissionBreakdown.map(rep => getRepClearanceStatus(rep.username));
      const qualifyingCount = statuses.reduce((s, st) => s + st.qualifyingCount, 0);
      const pendingQualifyingCount = statuses.reduce((s, st) => s + st.pendingQualifyingCount, 0);
      const alreadyClearedCount = statuses.reduce((s, st) => s + st.alreadyClearedCount, 0);
      const skippedCount = statuses.reduce((s, st) => s + st.skippedCount, 0);
      const canClear = pendingQualifyingCount > 0 || alreadyClearedCount > 0;

      return {
        canClear,
        hasNewToClear: pendingQualifyingCount > 0,
        qualifyingCount,
        pendingQualifyingCount,
        alreadyClearedCount,
        skippedCount,
        reason: canClear
          ? ''
          : 'No invoices in this week meet clearance criteria (paid with visible proof of payment) yet.'
      };
    }

    return getRepClearanceStatus(target.username);
  };

  // Auditor Action: Clear ONLY qualifying invoices (paid + proof) for target agent(s).
  // Invoices that do not meet criteria remain untouched and NEVER delay qualifying ones.
  const handleClearAction = async () => {
    if (!isAuditor && !isAdmin) return;

    const eligibility = getClearanceEligibility(selectedRepForAction);
    if (!eligibility.canClear) {
      toast.error(`Cannot clear yet: ${eligibility.reason}`);
      return;
    }

    setIsClearing(true);
    try {
      const now = new Date().toISOString();
      const by = user?.name || user?.username || 'Auditor';
      const byUser = user?.username || 'auditor';

      const candidateReps = selectedRepForAction === 'all'
        ? repCommissionBreakdown
        : [selectedRepForAction];

      const updatedRepsMap: Record<string, any> = { ...(currentAudit?.reps || {}) };
      const newlyClearedInvIds = new Set<string>();
      let clearedAgentsCount = 0;
      let totalSkippedCount = 0;

      for (const rep of candidateReps) {
        if (!rep) continue;
        const repKey = rep.username;
        const repInvs = allWeekInvoices.filter(i => i.createdBy === repKey);

        // Strictly select qualifying invoices (paid + visible proof)
        const qualifyingInvs = repInvs.filter(isInvoiceQualifying);
        const toNewlyClear = qualifyingInvs.filter(i => !isInvoiceCleared(i));
        const alreadyClearedInvs = repInvs.filter(isInvoiceCleared);
        const skippedInvs = repInvs.filter(i => !isInvoiceQualifying(i) && !isInvoiceCleared(i));
        totalSkippedCount += skippedInvs.length;

        // If this agent has no qualifying invoices at all (and none previously cleared), skip without blocking others
        if (toNewlyClear.length === 0 && alreadyClearedInvs.length === 0) {
          continue;
        }

        const idsToNewlyClear = toNewlyClear.map(i => i.id);
        if (idsToNewlyClear.length > 0) {
          const { error: invErr } = await supabase.from('invoices').update({
            audit_status: 'cleared',
            profit_status: 'cleared',
            auditor_verified: true
          }).in('id', idsToNewlyClear);
          if (invErr) throw invErr;
          idsToNewlyClear.forEach(id => newlyClearedInvIds.add(id));
        }

        clearedAgentsCount += 1;

        const allClearedForRep = [...alreadyClearedInvs, ...toNewlyClear];
        const allClearedIds = Array.from(new Set(allClearedForRep.map(i => i.id)));
        const clearedCommissionTotal = rep.isSalesRep
          ? 0
          : allClearedForRep.reduce((s, i) => s + Number(i.profitTotal || 0), 0);
        const clearedUnpaidTotal = rep.isSalesRep
          ? 0
          : allClearedForRep
              .filter(i => !isInvoiceCommissionPaid(i))
              .reduce((s, i) => s + Number(i.profitTotal || 0), 0);
        const hasUnpaidCleared = !rep.isSalesRep && allClearedForRep.some(i => !isInvoiceCommissionPaid(i));

        const existingRepAudit = updatedRepsMap[repKey] || {};
        updatedRepsMap[repKey] = {
          ...existingRepAudit,
          username: repKey,
          name: rep.name,
          status: hasUnpaidCleared ? 'cleared' : (allClearedForRep.length > 0 && !rep.isSalesRep ? 'commission_paid' : 'cleared'),
          clearedAt: now,
          clearedBy: by,
          clearedByUsername: byUser,
          auditorNote: auditorNote.trim(),
          clearedInvoiceIds: allClearedIds,
          clearedCount: allClearedIds.length,
          pendingCriteriaCount: skippedInvs.length,
          commissionAmount: clearedCommissionTotal,
          clearedUnpaidCommission: clearedUnpaidTotal,
          invoiceCount: repInvs.length,
          totalSales: allClearedForRep.reduce((s, i) => s + Number(i.grandTotal || 0), 0),
          wholesaleCost: rep.isSalesRep ? 0 : allClearedForRep.reduce((s, i) => s + Number(i.wholesaleTotal || 0), 0),
          commissionStatus: hasUnpaidCleared ? 'unpaid' : (existingRepAudit.commissionStatus || 'paid')
        };
      }

      if (clearedAgentsCount === 0) {
        toast.error('No qualifying invoices were ready to clear.');
        setIsClearing(false);
        return;
      }

      // Check whether every invoice in the week is now cleared
      const allWeekNowCleared = allWeekInvoices.length > 0 && allWeekInvoices.every(
        inv => isInvoiceCleared(inv) || newlyClearedInvIds.has(inv.id)
      );

      const { error: auditErr } = await supabase.from('weekly_audits').upsert({
        week_key: auditDocId,
        status: allWeekNowCleared ? 'cleared' : 'partially_cleared',
        auditor_note: auditorNote.trim(),
        updated_at: now,
        reps: updatedRepsMap
      });
      if (auditErr) throw auditErr;

      // Update local state immediately
      setWeeklyAudits(prev => ({
        ...prev,
        [auditDocId]: {
          ...(prev[auditDocId] || {}),
          id: auditDocId,
          week_key: auditDocId,
          status: allWeekNowCleared ? 'cleared' : 'partially_cleared',
          auditor_note: auditorNote.trim(),
          updated_at: now,
          reps: updatedRepsMap
        }
      }));

      setInvoices(prev => prev.map(inv => {
        if (newlyClearedInvIds.has(inv.id)) {
          return {
            ...inv,
            auditStatus: 'cleared',
            profitStatus: 'cleared',
            auditorVerified: true
          };
        }
        return inv;
      }));

      // Notify Admin badge & Dashboard listeners immediately
      window.dispatchEvent(new Event('gcis-audit-updated'));

      const newlyClearedCount = newlyClearedInvIds.size;
      if (newlyClearedCount > 0) {
        const skippedNote = totalSkippedCount > 0
          ? ` (${totalSkippedCount} invoice(s) not meeting criteria remained pending)`
          : '';
        if (selectedRepForAction === 'all') {
          toast.success(`Cleared ${newlyClearedCount} qualifying invoice(s) across ${clearedAgentsCount} agent(s)${skippedNote}. Admin notified for payment!`);
        } else {
          toast.success(`Cleared ${newlyClearedCount} qualifying invoice(s) for ${selectedRepForAction?.name || selectedRepForAction?.username}${skippedNote}. Admin notified for payment!`);
        }
      } else {
        toast.success(`Auditor clearance note updated for ${selectedRepForAction === 'all' ? `Week ${selectedWeek.weekNum}` : selectedRepForAction?.name}.`);
      }

      setShowClearModal(false);
      setSelectedRepForAction(null);
      setAuditorNote('');
    } catch (err: any) {
      toast.error('Failed to clear: ' + (err.message || 'Error'));
    } finally {
      setIsClearing(false);
    }
  };

  // Admin Action: Mark Commission Paid ONLY for cleared, unpaid-commission invoices
  const handlePayoutAction = async () => {
    if (!isAdmin) return;
    setIsPayingCommission(true);
    try {
      const now = new Date().toISOString();
      const by = user?.name || user?.username || 'Admin';

      const repsToPay = selectedRepForAction === 'all'
        ? repCommissionBreakdown.filter(r => r.isCleared && !r.isSalesRep)
        : [selectedRepForAction];

      const updatedRepsMap: Record<string, any> = { ...(currentAudit?.reps || {}) };
      const newlyPaidInvIds = new Set<string>();
      let paidAmountTotal = 0;

      for (const rep of repsToPay) {
        if (!rep || rep.isSalesRep) continue;
        const repKey = rep.username;
        const repInvs = allWeekInvoices.filter(i => i.createdBy === repKey);

        // Strictly pay ONLY invoices that have been cleared by Auditor and not yet commission-paid
        const clearedUnpaidInvs = repInvs.filter(i => isInvoiceCleared(i) && !isInvoiceCommissionPaid(i));
        const idsToPay = clearedUnpaidInvs.map(i => i.id);

        if (idsToPay.length > 0) {
          const { error: invErr } = await supabase.from('invoices').update({
            profit_status: 'paid'
          }).in('id', idsToPay);
          if (invErr) throw invErr;

          idsToPay.forEach(id => newlyPaidInvIds.add(id));
          paidAmountTotal += clearedUnpaidInvs.reduce((s, i) => s + Number(i.profitTotal || 0), 0);
        }

        const existingRepAudit = updatedRepsMap[repKey] || {};
        const totalClearedComm = repInvs
          .filter(isInvoiceCleared)
          .reduce((s, i) => s + Number(i.profitTotal || 0), 0);

        updatedRepsMap[repKey] = {
          ...existingRepAudit,
          username: repKey,
          name: rep.name,
          commissionStatus: 'paid',
          status: 'commission_paid',
          commissionPaidAt: now,
          commissionPaidBy: by,
          commissionPaidNote: payoutRefNote.trim(),
          commissionAmount: totalClearedComm,
          clearedUnpaidCommission: 0
        };
      }

      const allWeekPaid = allWeekInvoices.length > 0 && allWeekInvoices.every(
        inv => isInvoiceCommissionPaid(inv) || newlyPaidInvIds.has(inv.id) || inv.profitStatus === 'salaried_staff'
      );

      const { error: auditErr } = await supabase.from('weekly_audits').upsert({
        week_key: auditDocId,
        commission_paid_note: payoutRefNote.trim(),
        status: allWeekPaid ? 'commission_paid' : 'partially_cleared',
        updated_at: now,
        reps: updatedRepsMap
      });
      if (auditErr) throw auditErr;

      // Update local state immediately
      setWeeklyAudits(prev => ({
        ...prev,
        [auditDocId]: {
          ...(prev[auditDocId] || {}),
          id: auditDocId,
          week_key: auditDocId,
          commission_paid_note: payoutRefNote.trim(),
          status: allWeekPaid ? 'commission_paid' : 'partially_cleared',
          updated_at: now,
          reps: updatedRepsMap
        }
      }));

      setInvoices(prev => prev.map(inv => {
        if (newlyPaidInvIds.has(inv.id)) {
          return {
            ...inv,
            profitStatus: 'paid'
          };
        }
        return inv;
      }));

      // Refresh Admin badge & Dashboard listeners immediately
      window.dispatchEvent(new Event('gcis-audit-updated'));

      if (newlyPaidInvIds.size > 0) {
        if (selectedRepForAction === 'all') {
          toast.success(`Paid ₦${paidAmountTotal.toLocaleString()} across ${newlyPaidInvIds.size} cleared invoice(s)!`);
        } else {
          toast.success(`Commission payout of ₦${paidAmountTotal.toLocaleString()} (${newlyPaidInvIds.size} cleared invoice(s)) marked as PAID for ${selectedRepForAction?.name || selectedRepForAction?.username}!`);
        }
      } else {
        toast.success('Payout details updated.');
      }

      setShowPayoutModal(false);
      setSelectedRepForAction(null);
      setPayoutRefNote('');
    } catch (err: any) {
      toast.error('Failed to mark commission paid: ' + (err.message || 'Error'));
    } finally {
      setIsPayingCommission(false);
    }
  };

  // Export Weekly CSV
  const handleExportWeek = () => {
    const rows = weekInvoices.map(inv => ({
      'Week': selectedWeek.label,
      'Invoice #': inv.invoiceNumber,
      'Date': inv.issueDate,
      'Sales Rep': inv.createdBy,
      'Client': inv.clientName,
      'Wholesale Cost (₦)': inv.wholesaleTotal || 0,
      'Sale Amount (₦)': inv.grandTotal || 0,
      'Commission / Profit (₦)': inv.profitTotal || 0,
      'Client Status': inv.status || 'unpaid',
      'Proof Uploaded': hasInvoiceProof(inv) ? 'YES' : 'NO',
      'Auditor Verified': inv.auditorVerified ? 'VERIFIED' : 'PENDING',
      'Auditor Clearance': isInvoiceCleared(inv) ? 'CLEARED' : 'PENDING',
      'Commission Status': inv.profitStatus || 'unpaid'
    }));

    exportToCSV(rows, `weekly_audit_${selectedWeek.weekKey}.csv`);
    toast.success('Weekly audit exported successfully');
  };

  if (!isAdmin && !isAuditor) {
    return (
      <div className="p-8 text-center text-red-600 font-bold max-w-md mx-auto mt-12 bg-red-50 p-6 rounded-lg border border-red-200">
        Access Denied. Only Auditors and Administrators can access the Weekly Audit & Payout Hub.
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto w-full space-y-6">
      {/* Top Header */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 bg-white p-6 rounded-xl border border-gray-200 shadow-xs">
        <div>
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-[#0F5132]/10 text-[#0F5132] rounded-lg">
              <ShieldCheck className="w-7 h-7 text-[#0F5132]" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-gray-900 tracking-tight">
                Weekly Audit & Commission Clearance
              </h1>
              <p className="text-xs text-gray-500 mt-0.5">
                Auditor inspects weekly invoices and verifies proof of payments before clearing. Admin reviews cleared commissions and marks payouts as paid.
              </p>
            </div>
          </div>
        </div>

        {/* Week Navigator */}
        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
          <button
            onClick={() => setSelectedWeek(shiftWeek(selectedWeek.mondayDate, -1))}
            className="p-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-md transition-colors"
            title="Previous Week"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>

          <select
            value={selectedWeek.weekKey}
            onChange={(e) => {
              const found = recentWeeks.find(w => w.weekKey === e.target.value);
              if (found) setSelectedWeek(found);
            }}
            className="border border-gray-300 rounded-md py-2 px-3 text-sm font-bold bg-white text-gray-800 outline-none focus:ring-2 focus:ring-[#198754]"
          >
            {recentWeeks.map(w => (
              <option key={w.weekKey} value={w.weekKey}>
                {w.label} {w.weekKey === getWeekInfo().weekKey ? '(Current Week)' : ''}
              </option>
            ))}
          </select>

          <button
            onClick={() => setSelectedWeek(shiftWeek(selectedWeek.mondayDate, 1))}
            className="p-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-md transition-colors"
            title="Next Week"
          >
            <ChevronRight className="w-5 h-5" />
          </button>

          <button
            onClick={() => setSelectedWeek(getWeekInfo())}
            className="px-3 py-2 text-xs font-semibold bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-md transition-colors"
          >
            Current Week
          </button>

          <button
            onClick={handleExportWeek}
            disabled={weekInvoices.length === 0}
            className="flex items-center gap-1.5 px-3 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md text-xs font-semibold shadow-xs disabled:opacity-50 transition-colors ml-auto lg:ml-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Admin Live Notification Queue: Current Week Payouts */}
      {isAdmin && currentWeekPendingPayouts.length > 0 && (
        <div className="bg-gradient-to-r from-[#0F5132] to-[#198754] text-white rounded-xl border border-emerald-600 shadow-md overflow-hidden">
          <div className="p-5 flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 border-b border-white/15">
            <div className="flex items-start gap-3.5">
              <div className="p-2.5 bg-white/15 rounded-xl shrink-0 relative">
                <Bell className="w-6 h-6 text-white" />
                <span className="absolute -top-1 -right-1 w-5 h-5 bg-amber-400 text-[#0F5132] text-[10px] font-black rounded-full flex items-center justify-center shadow">
                  {currentWeekPendingPayouts.length}
                </span>
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="bg-amber-300 text-[#0F5132] text-[10px] uppercase font-black px-2 py-0.5 rounded-full">
                    Action Required • {selectedWeek.label}
                  </span>
                  <span className="text-xs text-emerald-100 font-semibold">
                    {currentWeekPendingPayouts.length} Cleared Payout{currentWeekPendingPayouts.length > 1 ? 's' : ''} Ready for This Week
                  </span>
                </div>
                <h2 className="text-lg font-bold text-white mt-0.5">
                  Sales Agents Cleared by Auditor for {selectedWeek.label} — Ready for Payment
                </h2>
                <p className="text-xs text-emerald-100 mt-0.5">
                  Proceed to disburse cleared commissions for {selectedWeek.label} totaling{' '}
                  <strong className="text-white font-mono text-sm">₦{currentWeekPendingPayouts.reduce((s, p) => s + p.unpaidClearedCommission, 0).toLocaleString()}</strong>.
                </p>
              </div>
            </div>
          </div>

          <div className="p-4 bg-black/10 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {currentWeekPendingPayouts.map(item => {
              const matchingRep = repCommissionBreakdown.find(r => r.username === item.username);

              return (
                <div
                  key={item.key}
                  className="bg-white text-gray-900 rounded-lg p-3.5 shadow-sm border border-emerald-200 flex flex-col justify-between gap-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-sm text-gray-900 truncate">{item.name}</span>
                        <span className="text-[11px] text-gray-500">@{item.username}</span>
                      </div>
                      <p className="text-[11px] text-gray-500 mt-0.5">
                        {item.clearedInvoiceCount} cleared invoice{item.clearedInvoiceCount > 1 ? 's' : ''} • Cleared by {item.clearedBy}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="text-[10px] uppercase font-bold text-purple-600 block">To Pay</span>
                      <span className="text-base font-black font-mono text-purple-800">
                        ₦{item.unpaidClearedCommission.toLocaleString()}
                      </span>
                    </div>
                  </div>

                  {item.auditorNote && (
                    <p className="text-[11px] text-gray-600 bg-gray-50 px-2 py-1 rounded border border-gray-200 italic truncate" title={item.auditorNote}>
                      "{item.auditorNote}"
                    </p>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    {matchingRep ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedRep(item.username);
                          setSelectedRepForAction(matchingRep);
                          setPayoutRefNote(matchingRep.commissionPaidNote || '');
                          setShowPayoutModal(true);
                        }}
                        className="w-full px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-md text-xs font-bold flex items-center justify-center gap-1.5 transition-colors shadow-xs"
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        Pay ₦{item.unpaidClearedCommission.toLocaleString()}
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Admin Live Notification Queue: Other / Previous Weeks Payouts */}
      {isAdmin && otherWeeksPendingPayouts.length > 0 && (
        <details className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden group">
          <summary className="p-4 bg-gray-50 hover:bg-gray-100 cursor-pointer flex items-center justify-between text-xs font-bold text-gray-700 transition-colors">
            <span className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-emerald-700" />
              Pending Payouts From Previous / Other Weeks ({otherWeeksPendingPayouts.length} agent(s) • ₦{otherWeeksPendingPayouts.reduce((s, p) => s + p.unpaidClearedCommission, 0).toLocaleString()})
            </span>
            <span className="text-emerald-700 group-open:rotate-180 transition-transform">▼</span>
          </summary>
          <div className="p-4 bg-white border-t border-gray-200 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {otherWeeksPendingPayouts.map(item => (
              <div
                key={item.key}
                className="bg-gray-50 rounded-lg p-3.5 border border-gray-200 flex flex-col justify-between gap-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-bold text-sm text-gray-900 truncate">{item.name}</span>
                      <span className="text-[11px] text-gray-500">@{item.username}</span>
                    </div>
                    <p className="text-[11px] font-bold text-emerald-800 mt-0.5">
                      {item.weekInfo.label}
                    </p>
                    <p className="text-[11px] text-gray-500 mt-0.5">
                      {item.clearedInvoiceCount} cleared invoice{item.clearedInvoiceCount > 1 ? 's' : ''} • Cleared by {item.clearedBy}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="text-[10px] uppercase font-bold text-purple-600 block">To Pay</span>
                    <span className="text-base font-black font-mono text-purple-800">
                      ₦{item.unpaidClearedCommission.toLocaleString()}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setSelectedWeek(item.weekInfo);
                    setSelectedRep(item.username);
                  }}
                  className="w-full px-3 py-1.5 bg-[#0F5132] hover:bg-[#198754] text-white rounded-md text-xs font-bold flex items-center justify-center gap-1.5 transition-colors shadow-xs"
                >
                  Switch to {item.weekInfo.weekKey} &amp; Pay
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Week Status & Action Banner */}
      <div className={`p-6 rounded-xl border shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-4 transition-all ${
        isFullyCommissionPaid 
          ? 'bg-emerald-50/80 border-emerald-300 text-emerald-950'
          : isFullyCleared 
          ? 'bg-blue-50/80 border-blue-300 text-blue-950'
          : isPartiallyCleared
          ? 'bg-indigo-50/80 border-indigo-300 text-indigo-950'
          : 'bg-amber-50/80 border-amber-300 text-amber-950'
      }`}>
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs uppercase font-extrabold tracking-wider px-2.5 py-0.5 rounded-full bg-white shadow-xs">
              {selectedWeek.weekKey} Status
            </span>
            {isFullyCommissionPaid ? (
              <span className="inline-flex items-center gap-1.5 bg-emerald-600 text-white text-xs font-bold px-3 py-1 rounded-full shadow-xs">
                <CheckCircle2 className="w-4 h-4" /> All Cleared Commissions Paid
              </span>
            ) : isFullyCleared ? (
              <span className="inline-flex items-center gap-1.5 bg-blue-600 text-white text-xs font-bold px-3 py-1 rounded-full shadow-xs">
                <ShieldCheck className="w-4 h-4" /> All Invoices Cleared ({totalClearedInvoicesInWeek}/{allWeekInvoices.length}) • Payout Ready
              </span>
            ) : isPartiallyCleared ? (
              <span className="inline-flex items-center gap-1.5 bg-indigo-600 text-white text-xs font-bold px-3 py-1 rounded-full shadow-xs">
                <ShieldCheck className="w-4 h-4" /> Partially Cleared ({totalClearedInvoicesInWeek} of {allWeekInvoices.length} Invoices)
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 bg-amber-600 text-white text-xs font-bold px-3 py-1 rounded-full shadow-xs">
                <Clock className="w-4 h-4" /> Pending Auditor Clearance ({totalPendingQualifyingInvoices} Qualifying Ready)
              </span>
            )}
          </div>

          <h2 className="text-lg font-bold">
            {isFullyCommissionPaid 
              ? `Week ${selectedWeek.weekNum} Commissions Fully Paid!`
              : isFullyCleared 
              ? `Week ${selectedWeek.weekNum}: All ${totalClearedInvoicesInWeek} Invoice(s) Cleared by Auditor`
              : isPartiallyCleared
              ? `Week ${selectedWeek.weekNum}: ${totalClearedInvoicesInWeek} of ${allWeekInvoices.length} Invoice(s) Cleared`
              : `Auditor Review for Week ${selectedWeek.weekNum} in Progress`}
          </h2>

          <p className="text-xs opacity-80 max-w-2xl">
            {isFullyCommissionPaid 
              ? `All sales agents' commissions for this week have been disbursed and marked as paid.`
              : isFullyCleared 
              ? `Auditor confirmed payment proofs and cleared all qualifying invoices. Admin can now mark cleared commissions as paid.`
              : isPartiallyCleared
              ? `Auditor has cleared ${totalClearedInvoicesInWeek} qualifying invoice(s) across ${clearedRepsCount} agent(s). Admin can already pay cleared commissions while remaining pending invoices do not delay payouts.`
              : `Qualifying invoices (paid with visible proof of payment) can be cleared immediately without being delayed by invoices still missing proof.`}
          </p>
        </div>

        {/* Action Buttons for Auditor and Admin */}
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {/* Download Audit Report CSV Button */}
          <button
            onClick={() => {
              if (allWeekInvoices.length === 0) {
                toast.error('No invoices found for this week to export.');
                return;
              }
              const reportRows = allWeekInvoices.map((inv: any) => ({
                'Invoice Number': inv.invoiceNumber,
                'Issue Date': inv.issueDate || inv.createdAt?.slice(0, 10),
                'Client Name': inv.clientName,
                'Sales Rep / Agent': inv.createdBy,
                'Subtotal': inv.subtotal,
                'VAT Rate': inv.vatRate || 0,
                'VAT Amount': inv.vatAmount || 0,
                'Grand Total': inv.grandTotal,
                'Wholesale Total': inv.wholesaleTotal || 0,
                'Commission / Profit': inv.profitTotal || 0,
                'Payment Status': inv.status,
                'Auditor Verified': inv.auditorVerified ? 'Yes' : 'No',
                'Auditor Clearance': isInvoiceCleared(inv) ? 'Cleared' : 'Pending',
                'Commission Status': inv.profitStatus || 'unpaid'
              }));
              exportToCSV(reportRows, `GCIS_Audit_Report_${selectedWeek.weekKey}.csv`);
              toast.success(`Audit report for ${selectedWeek.label} exported successfully!`);
            }}
            className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-lg text-sm font-bold flex items-center gap-2 shadow-xs transition-colors"
            title="Export filtered weekly data as CSV"
          >
            <Download className="w-4 h-4 text-gray-600" />
            Download Audit Report
          </button>

          {/* Admin Batch Payout Button */}
          {isAdmin && repsReadyForPayoutCount > 0 && (
            <button
              onClick={() => {
                setSelectedRepForAction('all');
                setPayoutRefNote(currentAudit?.commissionPaidNote || '');
                setShowPayoutModal(true);
              }}
              className="px-4 py-2.5 rounded-lg text-sm font-bold flex items-center gap-2 shadow-sm transition-all bg-blue-600 text-white hover:bg-blue-700 animate-pulse"
            >
              <CreditCard className="w-4 h-4" />
              Pay Cleared (₦{clearedUnpaidCommission.toLocaleString()})
            </button>
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-xs">
          <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">Weekly Invoiced</p>
          <p className="text-2xl font-black text-gray-900 mt-1 font-mono">
            ₦{totalSales.toLocaleString()}
          </p>
          <div className="mt-2 text-xs text-gray-500 flex items-center gap-1.5">
            <span className="font-semibold text-gray-700">{weekInvoices.length}</span> invoices in week
          </div>
        </div>

        <div className="bg-white p-5 rounded-xl border border-emerald-200 bg-emerald-50/20 shadow-xs">
          <p className="text-xs font-bold text-emerald-700 uppercase tracking-wider">Paid by Clients</p>
          <p className="text-2xl font-black text-emerald-700 mt-1 font-mono">
            ₦{weekInvoices.filter(i => i.status === 'paid').reduce((s, i) => s + (i.grandTotal || 0), 0).toLocaleString()}
          </p>
          <div className="mt-2 text-xs text-emerald-800 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span className="font-semibold">{paidInvoicesCount}</span> of {weekInvoices.length} paid
          </div>
        </div>

        <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-xs">
          <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">Wholesale Cost</p>
          <p className="text-2xl font-black text-gray-700 mt-1 font-mono">
            ₦{totalWholesale.toLocaleString()}
          </p>
          <div className="mt-2 text-xs text-gray-500">
            Company base inventory cost
          </div>
        </div>

        <div className="bg-white p-5 rounded-xl border border-purple-200 bg-purple-50/20 shadow-xs">
          <p className="text-xs font-bold text-purple-700 uppercase tracking-wider">Week's Commission / Profit</p>
          <p className="text-2xl font-black text-purple-700 mt-1 font-mono">
            ₦{totalCommission.toLocaleString()}
          </p>
          <div className="mt-2 text-xs text-purple-800 flex items-center justify-between">
            <span>Proofs Uploaded: <strong>{proofUploadedCount}</strong> / {weekInvoices.length}</span>
            <span className="font-bold">{isCommissionPaid ? 'PAID' : isCleared ? 'APPROVED' : 'PENDING'}</span>
          </div>
        </div>
      </div>

      {/* Sales Rep Commission Breakdown Card & Per-User Clearance Hub */}
      {repCommissionBreakdown.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-200 shadow-xs p-5">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 mb-4 pb-3 border-b border-gray-100">
            <div>
              <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                <UserCheck className="w-5 h-5 text-[#0F5132]" />
                Per-User Clearance &amp; Commission Hub — {selectedWeek.label}
              </h3>
              <p className="text-xs text-gray-500 mt-0.5">
                Auditors can clear each sales rep individually once their proofs match. Admins can then pay commissions per cleared rep.
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="px-2.5 py-1 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded font-bold">
                {clearedRepsCount} of {totalRepsCount} Cleared
              </span>
              <span className="px-2.5 py-1 bg-purple-50 text-purple-800 border border-purple-200 rounded font-bold">
                {paidRepsCount} of {totalRepsCount} Paid
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {repCommissionBreakdown.map((rep) => {
              const allProofsUploaded = rep.proofsCount === rep.count && rep.count > 0;
              const repStatus = getRepClearanceStatus(rep.username);

              return (
                <div 
                  key={rep.username} 
                  className={`p-4 rounded-xl border transition-all flex flex-col justify-between gap-3 shadow-xs ${
                    rep.isCommissionPaid && rep.isFullyCleared
                      ? 'bg-emerald-50/50 border-emerald-300'
                      : rep.hasUnpaidClearedCommission
                      ? 'bg-blue-50/60 border-blue-300'
                      : rep.isCleared
                      ? 'bg-indigo-50/40 border-indigo-200'
                      : 'bg-white border-gray-200 hover:border-gray-300'
                  }`}
                >
                  {/* Rep Info & Header */}
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="text-sm font-bold text-gray-900">{rep.name}</p>
                          <span className="text-[11px] font-semibold text-gray-500">@{rep.username}</span>
                          {rep.isSalesRep ? (
                            <span className="text-[10px] bg-emerald-100 text-emerald-800 font-bold px-1.5 py-0.5 rounded">
                              Sales Rep (Staff)
                            </span>
                          ) : (
                            <span className="text-[10px] bg-blue-100 text-blue-800 font-bold px-1.5 py-0.5 rounded">
                              ★ {rep.pricingTier?.toUpperCase()} Agent
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-gray-500 mt-0.5">
                          {rep.count} invoice(s) • Sales: <strong className="text-gray-700">₦{rep.totalSales.toLocaleString()}</strong>
                        </p>
                      </div>

                      <div className="text-right shrink-0">
                        {rep.isSalesRep ? (
                          <div>
                            <span className="text-[10px] text-emerald-700 font-bold uppercase tracking-wider block">Staff Pay</span>
                            <span className="text-xs font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">Salaried (₦0 Comm)</span>
                          </div>
                        ) : (
                          <div>
                            <span className="text-[10px] text-purple-600 font-bold uppercase tracking-wider block">
                              {rep.isCleared && !rep.isFullyCleared ? 'Cleared / Total' : 'Commission'}
                            </span>
                            <span className="text-base font-mono font-black text-purple-700">
                              ₦{(rep.isCleared ? rep.clearedCommission : rep.commission).toLocaleString()}
                            </span>
                            {rep.isCleared && rep.clearedCommission !== rep.commission && (
                              <span className="block text-[10px] text-gray-500 font-mono">
                                of ₦{rep.commission.toLocaleString()} total
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Criteria & Clearance Breakdown Pills */}
                    <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className={`px-2 py-0.5 rounded font-medium border ${
                        allProofsUploaded ? 'bg-green-50 text-green-800 border-green-200' : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}>
                        {rep.qualifyingCount} of {rep.count} Meet Criteria
                      </span>

                      {rep.clearedCount > 0 && (
                        <span className="px-2 py-0.5 rounded font-bold border bg-emerald-50 text-emerald-800 border-emerald-200">
                          {rep.clearedCount} Cleared
                        </span>
                      )}

                      {rep.pendingQualifyingCount > 0 && (
                        <span className="px-2 py-0.5 rounded font-bold border bg-blue-50 text-blue-700 border-blue-200">
                          {rep.pendingQualifyingCount} Ready to Clear
                        </span>
                      )}

                      {rep.missingProofCount > 0 && (
                        <span className="px-2 py-0.5 rounded font-semibold border bg-amber-50 text-amber-700 border-amber-200 flex items-center gap-1" title="Does not delay clearing qualifying invoices">
                          <AlertTriangle className="w-3 h-3 text-amber-500" />
                          {rep.missingProofCount} Missing Proof (Skipped)
                        </span>
                      )}

                      {!isAuditor && rep.unpaidClientCount > 0 && (
                        <span className="px-2 py-0.5 rounded font-semibold border bg-gray-100 text-gray-600 border-gray-200">
                          {rep.unpaidClientCount} Unpaid (Pending)
                        </span>
                      )}
                    </div>

                    {/* Clearance & Payout Badges */}
                    <div className="mt-3 pt-2.5 border-t border-gray-100 space-y-1.5">
                      {/* Auditor Clearance Row */}
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-gray-500 text-[11px]">Auditor Status:</span>
                        {rep.isFullyCleared ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-100/80 px-2 py-0.5 rounded">
                            <ShieldCheck className="w-3 h-3 text-emerald-700" />
                            All {rep.clearedCount} Cleared by {rep.clearedBy || 'Auditor'}
                          </span>
                        ) : rep.isCleared ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-800 bg-indigo-100/80 px-2 py-0.5 rounded">
                            <ShieldCheck className="w-3 h-3 text-indigo-700" />
                            {rep.clearedCount}/{rep.count} Cleared ({rep.clearedBy || 'Auditor'})
                          </span>
                        ) : (
                          <span className="text-[11px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                            {rep.pendingQualifyingCount > 0
                              ? `${rep.pendingQualifyingCount} Ready to Clear`
                              : 'Waiting for Payment Proof'}
                          </span>
                        )}
                      </div>
                      {rep.auditorNote && (
                        <p className="text-[11px] text-gray-600 bg-white/80 p-1.5 rounded border border-gray-200 italic">
                          "{rep.auditorNote}"
                        </p>
                      )}

                      {/* Admin Payout Row */}
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-gray-500 text-[11px]">Commission Payout:</span>
                        {rep.isSalesRep ? (
                          <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                            Salaried Staff (No Commission Needed)
                          </span>
                        ) : rep.hasUnpaidClearedCommission ? (
                          <span className="text-[11px] font-bold text-blue-700 bg-blue-100/80 px-2 py-0.5 rounded">
                            Ready to Pay: ₦{rep.clearedUnpaidCommission.toLocaleString()} ({rep.clearedUnpaidCount} inv)
                          </span>
                        ) : rep.isCommissionPaid ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-100/80 px-2 py-0.5 rounded">
                            <CheckCircle2 className="w-3 h-3 text-emerald-700" />
                            Paid ₦{rep.paidCommission.toLocaleString()} ({rep.paidCommissionCount} inv)
                          </span>
                        ) : (
                          <span className="text-[11px] text-gray-400">
                            Awaiting Auditor Clearance
                          </span>
                        )}
                      </div>
                      {rep.commissionPaidNote && (
                        <p className="text-[11px] text-gray-600 bg-white/80 p-1.5 rounded border border-gray-200">
                          <span className="font-semibold text-gray-700">Ref:</span> {rep.commissionPaidNote}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Actions for this user */}
                  <div className="pt-2 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2 mt-auto">
                    <button
                      type="button"
                      onClick={() => setSelectedRep(selectedRep === rep.username ? 'all' : rep.username)}
                      className={`text-[11px] font-semibold px-2 py-1 rounded transition-colors ${
                        selectedRep === rep.username 
                          ? 'bg-[#0F5132] text-white' 
                          : 'bg-white hover:bg-gray-100 text-gray-600 border border-gray-200'
                      }`}
                    >
                      {selectedRep === rep.username ? 'Showing Only This Rep' : 'View Invoices'}
                    </button>

                    <div className="flex items-center gap-1.5 ml-auto">
                      {/* Auditor Clear Button for this user */}
                      {(isAuditor || isAdmin) && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedRepForAction(rep);
                            setAuditorNote(rep.auditorNote || '');
                            setShowClearModal(true);
                          }}
                          className={`text-xs font-bold px-2.5 py-1.5 rounded flex items-center gap-1 shadow-2xs transition-all ${
                            rep.hasPendingQualifying
                              ? 'bg-[#0F5132] text-white hover:bg-[#198754] active:scale-95'
                              : rep.isCleared
                              ? 'bg-white border border-gray-300 text-gray-700 hover:bg-gray-100'
                              : 'bg-amber-100 text-amber-800 border border-amber-300 hover:bg-amber-200'
                          }`}
                          title={!repStatus.canClear ? repStatus.reason : undefined}
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          {rep.hasPendingQualifying
                            ? `Clear ${rep.pendingQualifyingCount} Qualifying`
                            : rep.isCleared
                            ? 'Edit Note'
                            : 'No Proof Yet'}
                        </button>
                      )}

                      {/* Admin Payout Button for this user */}
                      {isAdmin && rep.isCleared && (
                        rep.isSalesRep ? (
                          <span className="text-xs text-gray-400 font-medium px-2 py-1 bg-gray-100 rounded">
                            Salaried Staff
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedRepForAction(rep);
                              setPayoutRefNote(rep.commissionPaidNote || '');
                              setShowPayoutModal(true);
                            }}
                            className={`text-xs font-bold px-2.5 py-1.5 rounded flex items-center gap-1 shadow-2xs transition-all ${
                              rep.hasUnpaidClearedCommission
                                ? 'bg-blue-600 text-white hover:bg-blue-700 animate-pulse active:scale-95'
                                : 'bg-emerald-700 text-white hover:bg-emerald-800'
                            }`}
                          >
                            <CreditCard className="w-3.5 h-3.5" />
                            {rep.hasUnpaidClearedCommission
                              ? `Pay ₦${rep.clearedUnpaidCommission.toLocaleString()} (${rep.clearedUnpaidCount})`
                              : 'Edit Payout'}
                          </button>
                        )
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Filters & Search Bar */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs flex flex-col md:flex-row justify-between items-center gap-3">
        <div className="flex items-center gap-3 w-full md:w-auto">
          <div className="relative flex-1 md:w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input 
              type="text"
              placeholder="Search invoice #, client, or sales rep..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-4 py-2 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-[#198754] outline-none"
            />
          </div>

          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-gray-400" />
            <select
              value={selectedRep}
              onChange={(e) => setSelectedRep(e.target.value)}
              className="border border-gray-300 rounded-md py-2 px-3 text-sm bg-white text-gray-700 outline-none focus:ring-2 focus:ring-[#198754]"
            >
              <option value="all">All Sales Reps</option>
              {users.map(u => (
                <option key={u.id} value={u.username}>
                  {u.name} (@{u.username})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="text-xs text-gray-500 flex items-center gap-4">
          <span>Showing <strong>{weekInvoices.length}</strong> invoice(s) for <strong>{selectedWeek.label}</strong></span>
        </div>
      </div>

      {/* Invoices Audit Table */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm min-w-[1000px]">
            <thead className="bg-gray-50/80 border-b border-gray-200 text-xs font-bold text-gray-600 uppercase tracking-wider">
              <tr>
                <th className="px-4 py-3.5">Invoice #</th>
                <th className="px-4 py-3.5">Date</th>
                <th className="px-4 py-3.5">Sales Rep</th>
                <th className="px-4 py-3.5">Client</th>
                <th className="px-4 py-3.5 text-right">Sale Total</th>
                <th className="px-4 py-3.5 text-right">Wholesale Cost</th>
                <th className="px-4 py-3.5 text-right">Commission</th>
                <th className="px-4 py-3.5 text-center">Client Status</th>
                <th className="px-4 py-3.5 text-center">Proof of Payment</th>
                <th className="px-4 py-3.5 text-center">Auditor Verification</th>
                <th className="px-4 py-3.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <tr>
                  <td colSpan={11} className="p-8 text-center text-gray-500">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#0F5132] mx-auto mb-2"></div>
                    Loading week's invoices...
                  </td>
                </tr>
              ) : weekInvoices.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-16 text-center text-gray-500">
                    <p className="text-base font-semibold">No invoices recorded for {selectedWeek.label}.</p>
                    <p className="text-xs text-gray-400 mt-1">Use the week switcher above to inspect past or upcoming weeks.</p>
                  </td>
                </tr>
              ) : (
                weekInvoices.map((inv) => {
                  const hasProof = inv.proofOfPayment && inv.proofOfPayment.length > 0;
                  const isVerified = Boolean(inv.auditorVerified);

                  return (
                    <tr key={inv.id} className="hover:bg-gray-50/60 transition-colors">
                      <td className="px-4 py-3 font-mono font-bold text-gray-900">
                        {inv.invoiceNumber}
                      </td>
                      <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
                        {inv.issueDate}
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-semibold text-gray-800 text-xs">@{inv.createdBy || 'unknown'}</span>
                      </td>
                      <td className="px-4 py-3 font-medium text-gray-900">
                        {inv.clientName}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-gray-900 font-mono">
                        ₦{Number(inv.grandTotal || 0).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right text-gray-600 font-mono">
                        ₦{Number(inv.wholesaleTotal || 0).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-[#0F5132] font-mono">
                        ₦{Number(inv.profitTotal || 0).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className={`px-2 py-0.5 text-xs font-bold rounded-full uppercase ${
                          inv.status === 'paid' ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'
                        }`}>
                          {inv.status || 'unpaid'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center">
                        {hasProof ? (
                          <button
                            type="button"
                            onClick={() => setViewingProof(inv)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded text-xs font-semibold transition-colors"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            View Proof
                          </button>
                        ) : (
                          <span className="text-[11px] text-amber-600 bg-amber-50 px-2 py-0.5 rounded font-semibold border border-amber-200">
                            No Proof
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <div className="flex flex-col items-center gap-1">
                          {(isAuditor || isAdmin) ? (() => {
                            const cannotVerify = !isInvoiceQualifying(inv);
                            return (
                              <button
                                type="button"
                                disabled={cannotVerify}
                                onClick={() => handleToggleInvoiceVerified(inv)}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-bold transition-all shadow-xs ${
                                  cannotVerify
                                    ? 'bg-gray-100 text-gray-400 border border-gray-200 cursor-not-allowed opacity-60'
                                    : isVerified 
                                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200 border border-gray-300'
                                }`}
                                title={
                                  cannotVerify 
                                    ? !hasProof 
                                      ? "Proof of payment must be attached before verifying" 
                                      : "Invoice must be marked as paid before verifying"
                                    : "Click to toggle auditor proof verification match"
                                }
                              >
                                <Check className="w-3.5 h-3.5" />
                                {isVerified ? 'Match Verified' : 'Verify Match'}
                              </button>
                            );
                          })() : (
                            <span className={`text-xs font-bold ${isVerified ? 'text-emerald-700' : 'text-gray-400'}`}>
                              {isVerified ? '✓ Verified' : 'Pending'}
                            </span>
                          )}

                          {/* Per-invoice clearance & commission payout status pill */}
                          {isInvoiceCommissionPaid(inv) ? (
                            <span className="text-[10px] font-bold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full">
                              Commission Paid
                            </span>
                          ) : isInvoiceCleared(inv) ? (
                            <span className="text-[10px] font-bold text-blue-800 bg-blue-100 px-2 py-0.5 rounded-full">
                              Cleared • Ready to Pay
                            </span>
                          ) : isInvoiceQualifying(inv) ? (
                            <span className="text-[10px] font-semibold text-teal-800 bg-teal-50 border border-teal-200 px-2 py-0.5 rounded-full">
                              Meets Criteria
                            </span>
                          ) : (
                            <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                              {isInvoicePaid(inv) ? 'Pending Proof' : 'Unpaid • Pending'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <Link
                          to={`/invoice/${inv.id}`}
                          className="text-xs text-gray-600 hover:text-gray-900 bg-gray-100 hover:bg-gray-200 px-2.5 py-1 rounded font-medium transition-colors"
                        >
                          Invoice Details
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {weekInvoices.length > 0 && (
              <tfoot className="bg-gray-50 border-t-2 border-gray-300 font-bold text-xs uppercase text-gray-700">
                <tr>
                  <td colSpan={4} className="px-4 py-3.5 text-right tracking-wider">
                    Total for {selectedWeek.label}:
                  </td>
                  <td className="px-4 py-3.5 text-right font-mono text-sm font-black text-gray-900">
                    ₦{totalSales.toLocaleString()}
                  </td>
                  <td className="px-4 py-3.5 text-right font-mono text-sm text-gray-700">
                    ₦{totalWholesale.toLocaleString()}
                  </td>
                  <td className="px-4 py-3.5 text-right font-mono text-sm font-black text-[#0F5132]">
                    ₦{totalCommission.toLocaleString()}
                  </td>
                  <td colSpan={4} className="px-4 py-3.5 text-right text-gray-500 font-normal">
                    {proofUploadedCount} proof(s) uploaded • {weekInvoices.filter(i => i.auditorVerified).length} verified
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* End of Week Auditor Clearance & Admin Commission Payout Station */}
      <div className={`p-6 rounded-xl border shadow-sm transition-all ${
        isCommissionPaid 
          ? 'bg-emerald-50/90 border-emerald-300' 
          : isCleared 
          ? 'bg-blue-50/90 border-blue-300' 
          : 'bg-white border-gray-200'
      }`}>
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className={`p-2 rounded-lg ${isCommissionPaid ? 'bg-emerald-100 text-emerald-800' : isCleared ? 'bg-blue-100 text-blue-800' : 'bg-[#0F5132]/10 text-[#0F5132]'}`}>
                <ShieldCheck className="w-6 h-6" />
              </span>
              <div>
                <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                  End of Week Clearance &amp; Commission Payout — {selectedWeek.label}
                  {isCommissionPaid ? (
                    <span className="text-xs bg-emerald-600 text-white font-bold px-2.5 py-0.5 rounded-full">
                      ✓ Paid
                    </span>
                  ) : isCleared ? (
                    <span className="text-xs bg-blue-600 text-white font-bold px-2.5 py-0.5 rounded-full">
                      ✓ Cleared by Auditor
                    </span>
                  ) : (
                    <span className="text-xs bg-amber-500 text-white font-bold px-2.5 py-0.5 rounded-full">
                      Auditor Review Pending
                    </span>
                  )}
                </h3>
                <p className="text-xs text-gray-600 mt-0.5">
                  {isCommissionPaid 
                    ? `Commission payout of ₦${totalCommission.toLocaleString()} was marked as paid by Admin on ${currentAudit?.commissionPaidAt ? new Date(currentAudit.commissionPaidAt).toLocaleDateString() : ''}.`
                    : isCleared 
                    ? `Auditor (${currentAudit?.clearedBy || 'Auditor'}) confirmed all proofs and cleared this week on ${currentAudit?.clearedAt ? new Date(currentAudit.clearedAt).toLocaleDateString() : ''}. Admin can now mark commission paid.`
                    : 'Auditor confirms invoice totals match the bank payment proofs, then clicks "Cleared". Once cleared, Admin can mark commissions as paid.'}
                </p>
              </div>
            </div>

            {/* Reconciliation KPI Pill Bar */}
            <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
              <div className="px-3 py-1.5 rounded-md bg-gray-50 border border-gray-200 flex items-center gap-1.5">
                <span className="text-gray-500">Weekly Invoices:</span>
                <span className="font-bold text-gray-900">{weekInvoices.length}</span>
              </div>
              <div className="px-3 py-1.5 rounded-md bg-gray-50 border border-gray-200 flex items-center gap-1.5">
                <span className="text-gray-500">Proofs Uploaded:</span>
                <span className="font-bold text-gray-900">{proofUploadedCount} of {weekInvoices.length}</span>
              </div>
              <div className="px-3 py-1.5 rounded-md bg-gray-50 border border-gray-200 flex items-center gap-1.5">
                <span className="text-gray-500">Auditor Verified Matches:</span>
                <span className={`font-bold ${weekInvoices.filter(i => i.auditorVerified).length === weekInvoices.length && weekInvoices.length > 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {weekInvoices.filter(i => i.auditorVerified).length} of {weekInvoices.length}
                </span>
              </div>
              <div className="px-3 py-1.5 rounded-md bg-purple-50 border border-purple-200 flex items-center gap-1.5">
                <span className="text-purple-700 font-semibold">Total Commission:</span>
                <span className="font-mono font-bold text-purple-900">₦{totalCommission.toLocaleString()}</span>
              </div>
            </div>
          </div>

          {/* Action Area for Auditor and Admin */}
          <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto justify-end shrink-0">
            {/* Quick Helper for Auditor: Verify All Matches */}
            {(isAuditor || isAdmin) && weekInvoices.length > 0 && weekInvoices.some(i => !i.auditorVerified) && (
              <button
                type="button"
                onClick={handleVerifyAllMatches}
                className="px-3.5 py-2.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 text-xs font-bold transition-colors flex items-center gap-1.5 shadow-xs"
                title="Mark all invoices in this week as verified match"
              >
                <Check className="w-4 h-4 text-emerald-600" />
                Verify All Matches
              </button>
            )}

            {/* Auditor "Cleared" Button at end of the week */}
            {(isAuditor || isAdmin) && (
              <button
                type="button"
                onClick={() => {
                  setSelectedRepForAction('all');
                  setAuditorNote(currentAudit?.auditorNote || '');
                  setShowClearModal(true);
                }}
                disabled={repCommissionBreakdown.length === 0}
                className={`px-5 py-3 rounded-lg text-sm font-bold flex items-center gap-2 shadow-sm transition-all disabled:opacity-50 ${
                  totalPendingQualifyingInvoices === 0 && isCleared
                    ? 'bg-white border-2 border-emerald-600 text-emerald-800 hover:bg-emerald-50'
                    : 'bg-[#0F5132] text-white hover:bg-[#198754] ring-2 ring-[#0F5132]/30 active:scale-95'
                }`}
              >
                <ShieldCheck className="w-5 h-5" />
                {totalPendingQualifyingInvoices > 0
                  ? `Clear All Qualifying (${totalPendingQualifyingInvoices} inv)`
                  : isFullyCleared
                  ? '✓ All Invoices Cleared (Update Note)'
                  : `Cleared (${totalClearedInvoicesInWeek}/${allWeekInvoices.length})`}
              </button>
            )}

            {/* Admin Payout Button */}
            {isAdmin && (
              repsReadyForPayoutCount > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedRepForAction('all');
                    setPayoutRefNote(currentAudit?.commissionPaidNote || '');
                    setShowPayoutModal(true);
                  }}
                  className="px-5 py-3 rounded-lg text-sm font-bold flex items-center gap-2 shadow-sm transition-all bg-blue-600 text-white hover:bg-blue-700 animate-pulse ring-2 ring-blue-400 active:scale-95"
                >
                  <CreditCard className="w-5 h-5" />
                  Mark Cleared as Paid (₦{clearedUnpaidCommission.toLocaleString()} • {clearedUnpaidInvoicesCount} inv)
                </button>
              ) : clearedRepsCount > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedRepForAction('all');
                    setPayoutRefNote(currentAudit?.commissionPaidNote || '');
                    setShowPayoutModal(true);
                  }}
                  className="px-5 py-3 rounded-lg text-sm font-bold flex items-center gap-2 shadow-sm transition-all bg-emerald-700 text-white hover:bg-emerald-800"
                >
                  <CreditCard className="w-5 h-5" />
                  All Cleared Commissions Paid ✓
                </button>
              ) : (
                <div className="px-4 py-2.5 bg-gray-100 text-gray-500 rounded-lg text-xs font-semibold flex items-center gap-2 border border-gray-200">
                  <Clock className="w-4 h-4 text-amber-500" />
                  Waiting for Auditor clearance before Admin can mark commissions paid
                </div>
              )
            )}
          </div>
        </div>
      </div>

      {/* Auditor Clear Modal (Per-User or Batch — Criteria-Based Non-Blocking) */}
      {showClearModal && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full overflow-hidden border border-gray-100">
            <div className="p-5 border-b border-gray-200 bg-gray-50 flex justify-between items-center">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-6 h-6 text-[#0F5132]" />
                <h3 className="text-lg font-bold text-gray-900">
                  {selectedRepForAction === 'all' 
                    ? `Auditor Clearance: Qualifying Invoices — ${selectedWeek.label}` 
                    : `Auditor Clearance: ${selectedRepForAction?.name} (@${selectedRepForAction?.username})`}
                </h3>
              </div>
              <button 
                onClick={() => {
                  setShowClearModal(false);
                  setSelectedRepForAction(null);
                }} 
                className="text-gray-400 hover:text-gray-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {(() => {
                const eligibility = getClearanceEligibility(selectedRepForAction);
                if (!eligibility.canClear) {
                  return (
                    <div className="p-4 bg-red-50 border border-red-300 rounded-lg text-xs space-y-1.5">
                      <div className="flex items-center gap-2 font-bold text-red-800 text-sm">
                        <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                        <span>No Qualifying Invoices Ready Yet</span>
                      </div>
                      <p className="text-red-700 font-medium">
                        {eligibility.reason}
                      </p>
                      <p className="text-red-600 text-[11px] pt-1 border-t border-red-200">
                        <strong>Criteria:</strong> Only paid invoices with visible proof of payment attached can be cleared.
                      </p>
                    </div>
                  );
                }

                if (eligibility.skippedCount > 0) {
                  return (
                    <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-lg text-xs space-y-1">
                      <div className="flex items-center gap-2 font-bold text-amber-900">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                        <span>Partial Clearance Active (Non-Blocking)</span>
                      </div>
                      <p className="text-amber-800">
                        <strong>{eligibility.pendingQualifyingCount > 0 ? eligibility.pendingQualifyingCount : eligibility.qualifyingCount}</strong> invoice(s) passed criteria and will be cleared now.{' '}
                        <strong>{eligibility.skippedCount}</strong> invoice(s) that did not meet criteria will remain pending and will <strong>not</strong> delay payout for cleared invoices.
                      </p>
                    </div>
                  );
                }
                return null;
              })()}

              <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-lg space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-900">
                  {selectedRepForAction === 'all' ? 'Qualifying Audit Summary (All Agents)' : `Qualifying Summary for ${selectedRepForAction?.name}`}
                </h4>
                {selectedRepForAction === 'all' ? (
                  <div className="grid grid-cols-2 gap-2 text-xs text-emerald-900">
                    <div>• Ready to Clear Now: <strong>{totalPendingQualifyingInvoices} invoice(s)</strong></div>
                    <div>• Already Cleared: <strong>{totalClearedInvoicesInWeek} invoice(s)</strong></div>
                    <div>• Skipped (Pending Criteria): <strong>{totalNotMeetingCriteriaInWeek} invoice(s)</strong></div>
                    <div>• New Commission to Clear: <strong className="text-sm font-mono text-purple-700">₦{totalPendingQualifyingCommission.toLocaleString()}</strong></div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2 text-xs text-emerald-900">
                    <div>• Ready to Clear Now: <strong>{selectedRepForAction?.pendingQualifyingCount || 0} invoice(s)</strong></div>
                    <div>• Already Cleared: <strong>{selectedRepForAction?.clearedCount || 0} invoice(s)</strong></div>
                    <div>• Skipped (Pending Criteria): <strong>{selectedRepForAction?.notMeetingCriteriaCount || 0} invoice(s)</strong></div>
                    <div>• Commission to Clear: <strong className="text-sm font-mono text-purple-700">₦{Number((selectedRepForAction?.pendingQualifyingCount > 0 ? selectedRepForAction?.pendingQualifyingCommission : selectedRepForAction?.clearedCommission) || 0).toLocaleString()}</strong></div>
                  </div>
                )}
              </div>

              <p className="text-xs text-gray-600 leading-relaxed">
                Only invoices that meet clearance criteria (paid with visible payment proof) will be marked <strong>Cleared</strong>. Once cleared, the <strong>Admin will be immediately notified to proceed with payment</strong> for those cleared invoices.
              </p>

              <div>
                <label className="block text-xs font-bold text-gray-700 uppercase mb-1">
                  Auditor Clearance Note (Optional)
                </label>
                <textarea
                  rows={3}
                  value={auditorNote}
                  onChange={(e) => setAuditorNote(e.target.value)}
                  placeholder="e.g. Verified payment proofs matched bank deposits for qualifying invoices."
                  className="w-full border border-gray-300 rounded-md p-2.5 text-sm outline-none focus:ring-2 focus:ring-[#198754] resize-none"
                />
              </div>
            </div>

            <div className="p-4 border-t border-gray-200 bg-gray-50 flex justify-end gap-3">
              <button
                type="button"
                disabled={isClearing}
                onClick={() => {
                  setShowClearModal(false);
                  setSelectedRepForAction(null);
                }}
                className="px-4 py-2 border border-gray-300 text-gray-700 rounded-md text-sm font-medium hover:bg-gray-100 disabled:opacity-50"
              >
                Cancel
              </button>
              {(() => {
                const eligibility = getClearanceEligibility(selectedRepForAction);
                const isBlocked = !eligibility.canClear;

                return (
                  <button
                    type="button"
                    disabled={isClearing || isBlocked}
                    onClick={handleClearAction}
                    className="px-5 py-2 bg-[#0F5132] text-white rounded-md text-sm font-bold hover:bg-[#198754] transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
                    title={isBlocked ? eligibility.reason : undefined}
                  >
                    <ShieldCheck className="w-4 h-4" />
                    {isClearing 
                      ? 'Clearing...' 
                      : isBlocked
                      ? 'No Qualifying Invoices Yet'
                      : eligibility.pendingQualifyingCount > 0
                      ? selectedRepForAction === 'all'
                        ? `Confirm & Clear ${eligibility.pendingQualifyingCount} Qualifying Invoice(s)`
                        : `Confirm & Clear ${eligibility.pendingQualifyingCount} Invoice(s)`
                      : 'Update Clearance Note'}
                  </button>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Admin Payout Modal (Per-User or Batch — Strictly Cleared Unpaid Invoices) */}
      {showPayoutModal && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full overflow-hidden border border-gray-100">
            <div className="p-5 border-b border-gray-200 bg-blue-50 flex justify-between items-center">
              <div className="flex items-center gap-2">
                <CreditCard className="w-6 h-6 text-blue-700" />
                <h3 className="text-lg font-bold text-gray-900">
                  {selectedRepForAction === 'all'
                    ? `Mark Commission Paid: Cleared Agents — ${selectedWeek.label}`
                    : `Mark Commission Paid: ${selectedRepForAction?.name} (@${selectedRepForAction?.username})`}
                </h3>
              </div>
              <button 
                onClick={() => {
                  setShowPayoutModal(false);
                  setSelectedRepForAction(null);
                }} 
                className="text-gray-400 hover:text-gray-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="p-4 bg-purple-50 border border-purple-200 rounded-lg space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-xs font-bold uppercase tracking-wider text-purple-900">
                    Cleared Commission Payout:
                  </span>
                  <span className="text-xl font-black font-mono text-purple-800">
                    ₦{(
                      selectedRepForAction === 'all'
                        ? clearedUnpaidCommission
                        : Number(
                            selectedRepForAction?.hasUnpaidClearedCommission
                              ? selectedRepForAction?.clearedUnpaidCommission
                              : selectedRepForAction?.clearedCommission || 0
                          )
                    ).toLocaleString()}
                  </span>
                </div>
                {selectedRepForAction !== 'all' && (
                  <div className="text-xs text-purple-900 pt-1 border-t border-purple-200 space-y-0.5">
                    <div>
                      Paying <strong>{selectedRepForAction?.clearedUnpaidCount || 0}</strong> newly cleared invoice(s)
                      {selectedRepForAction?.notMeetingCriteriaCount > 0 && (
                        <span className="text-purple-700"> ({selectedRepForAction.notMeetingCriteriaCount} pending invoice(s) untouched)</span>
                      )}
                    </div>
                    <div>Cleared by Auditor: <strong>{selectedRepForAction?.clearedBy || 'Auditor'}</strong> on {selectedRepForAction?.clearedAt ? new Date(selectedRepForAction.clearedAt).toLocaleDateString() : 'N/A'}</div>
                    {selectedRepForAction?.auditorNote && (
                      <div>Auditor Note: <span className="italic">"{selectedRepForAction.auditorNote}"</span></div>
                    )}
                  </div>
                )}
              </div>

              {/* Breakdown per sales rep if paying all */}
              {selectedRepForAction === 'all' && (
                <div>
                  <p className="text-xs font-bold text-gray-700 uppercase mb-2">Cleared Sales Agents To Be Paid:</p>
                  <div className="max-h-40 overflow-y-auto divide-y divide-gray-100 border border-gray-200 rounded-md bg-gray-50/50">
                    {repCommissionBreakdown.filter(r => r.isCleared && !r.isSalesRep).map(rep => (
                      <div key={rep.username} className="p-2.5 flex justify-between items-center text-xs">
                        <div>
                          <span className="font-bold text-gray-900">{rep.name}</span>
                          <span className="text-gray-500 ml-1">(@{rep.username})</span>
                          <span className="text-gray-500 ml-1">• {rep.clearedUnpaidCount > 0 ? `${rep.clearedUnpaidCount} cleared inv` : `${rep.clearedCount} paid`}</span>
                          {!rep.hasUnpaidClearedCommission && <span className="ml-1.5 text-[10px] text-emerald-700 font-bold bg-emerald-100 px-1.5 py-0.5 rounded">Already Paid</span>}
                        </div>
                        <span className="font-mono font-bold text-purple-700">
                          ₦{(rep.hasUnpaidClearedCommission ? rep.clearedUnpaidCommission : rep.clearedCommission).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-gray-700 uppercase mb-1">
                  Payment Reference / Bank Transfer Note (Optional)
                </label>
                <textarea
                  rows={2}
                  value={payoutRefNote}
                  onChange={(e) => setPayoutRefNote(e.target.value)}
                  placeholder={selectedRepForAction === 'all' ? "e.g. Bank transfer batch #TRF-99023 paid to all cleared agents." : `e.g. Bank transfer ref #TRF-88201 sent to ${selectedRepForAction?.name}'s account.`}
                  className="w-full border border-gray-300 rounded-md p-2.5 text-sm outline-none focus:ring-2 focus:ring-[#198754] resize-none"
                />
              </div>
            </div>

            <div className="p-4 border-t border-gray-200 bg-gray-50 flex justify-end gap-3">
              <button
                type="button"
                disabled={isPayingCommission}
                onClick={() => {
                  setShowPayoutModal(false);
                  setSelectedRepForAction(null);
                }}
                className="px-4 py-2 border border-gray-300 text-gray-700 rounded-md text-sm font-medium hover:bg-gray-100 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isPayingCommission}
                onClick={handlePayoutAction}
                className="px-5 py-2 bg-blue-600 text-white rounded-md text-sm font-bold hover:bg-blue-700 transition-colors shadow-sm disabled:opacity-50 flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" />
                {isPayingCommission 
                  ? 'Processing Payout...' 
                  : selectedRepForAction === 'all' 
                  ? 'Confirm Cleared Commissions Paid' 
                  : `Confirm Commission Paid for ${selectedRepForAction?.name || selectedRepForAction?.username}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Proof of Payment Viewer Modal */}
      <ProofViewerModal
        isOpen={Boolean(viewingProof)}
        onClose={() => setViewingProof(null)}
        invoice={viewingProof}
        isAdmin={isAdmin}
        isAuditor={isAuditor}
        currentUsername={user?.username}
        isAudited={Boolean(
          isInvoiceCleared(viewingProof) ||
          viewingProof?.auditorVerified ||
          viewingProof?.isLocked ||
          viewingProof?.proofLocked
        )}
        onToggleVerified={handleToggleInvoiceVerified}
      />
    </div>
  );
}
