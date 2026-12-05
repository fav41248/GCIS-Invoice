import React, { useEffect, useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Clock, Trash2, Search, Download, FileText, ChevronLeft, ChevronRight, ArrowUpDown, X, Edit2, AlertTriangle, Check, Upload, ShieldCheck, ExternalLink, CheckCircle2, Filter } from 'lucide-react';
import { supabase } from '../supabase';
import { useAuth } from '../AuthContext';
import toast from 'react-hot-toast';
import { exportToCSV } from '../lib/utils';
import { processProofOfPayment, googleDriveSignIn, getDriveAccessToken, initDriveAuth } from '../lib/drive';
import { getWeekInfo } from '../lib/dateUtils';
import { ProofViewerModal } from '../components/ProofViewerModal';
import { MAX_PAYMENT_PROOFS, parseInvoiceProofs, serializeInvoiceProofs, ProofItem } from '../lib/proofUtils';

export default function Invoices() {
  const { user, isAdmin, isAuditor, isSalesRep, isSalesAgent, canViewCommission } = useAuth();
  const [invoices, setInvoices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  
  // Status filter: 'all' | 'paid' | 'unpaid'
  const [statusFilter, setStatusFilter] = useState<'all' | 'paid' | 'unpaid'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [sortField, setSortField] = useState('createdAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;

  const paidCount = useMemo(() => {
    return invoices.filter(inv => (inv.status || '').toLowerCase() === 'paid').length;
  }, [invoices]);

  const unpaidCount = useMemo(() => {
    return invoices.filter(inv => (inv.status || '').toLowerCase() !== 'paid').length;
  }, [invoices]);

  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [selectedInvoiceForPayment, setSelectedInvoiceForPayment] = useState<any>(null);
  const [proofFiles, setProofFiles] = useState<File[]>([]);
  const [proofNote, setProofNote] = useState('');
  const [isSubmittingProof, setIsSubmittingProof] = useState(false);
  const [viewingProof, setViewingProof] = useState<any>(null);
  
  // Proof edit & delete states
  const [isEditingProof, setIsEditingProof] = useState(false);
  const [editProofFile, setEditProofFile] = useState<File | null>(null);
  const [editProofNote, setEditProofNote] = useState('');
  const [isSavingProofEdit, setIsSavingProofEdit] = useState(false);
  const [showDeleteProofConfirm, setShowDeleteProofConfirm] = useState(false);
  const [isDeletingProof, setIsDeletingProof] = useState(false);

  const [driveConnected, setDriveConnected] = useState(false);
  const [isSigningInDrive, setIsSigningInDrive] = useState(false);

  const [userMap, setUserMap] = useState<Record<string, { role: string; name: string }>>({});
  const [weeklyAudits, setWeeklyAudits] = useState<Record<string, any>>({});

  useEffect(() => {
    initDriveAuth(
      () => setDriveConnected(true),
      () => setDriveConnected(false)
    );
  }, []);

  // Fetch weekly audits to track audited sales reps and periods
  useEffect(() => {
    const fetchAudits = async () => {
      try {
        const { data, error } = await supabase.from('weekly_audits').select('*');
        if (error) throw error;
        const map: Record<string, any> = {};
        (data || []).forEach((d: any) => {
          map[d.week_key] = d;
        });
        setWeeklyAudits(map);
      } catch (e) {
        console.warn('Error fetching audits in Invoices:', e);
      }
    };
    fetchAudits();
  }, []);

  // Fetch users map to identify sales reps vs sales agents
  useEffect(() => {
    const fetchUsers = async () => {
      try {
        const { data, error } = await supabase.from('users').select('*');
        if (error) throw error;
        const map: Record<string, { role: string; name: string }> = {};
        (data || []).forEach((u: any) => {
          const key = (u.username || u.id || '').toLowerCase();
          map[key] = {
            role: u.role || 'sales_agent',
            name: u.name || key
          };
        });
        setUserMap(map);
      } catch (e) {
        console.warn('Error fetching users in Invoices:', e);
      }
    };
    fetchUsers();
  }, []);

  useEffect(() => {
    if (!user) return;
    
    const fetchInvoices = async () => {
      try {
        let query = supabase.from('invoices').select('*').order('created_at', { ascending: false });

        if (!isAdmin && !isAuditor && user?.username) {
          query = query.eq('created_by', user.username);
        }

        if (isAuditor) {
          query = query.eq('status', 'paid');
        }

        const { data, error } = await query;
        if (error) throw error;

        let formatted = (data || []).map((inv: any) => ({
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

        if (isAuditor) {
          formatted = formatted.filter((inv: any) => {
            if ((inv.status || '').toLowerCase() !== 'paid') return false;
            const creatorKey = (inv.createdBy || '').toLowerCase();
            const creatorRole = userMap[creatorKey]?.role;
            if (creatorRole === 'sales_rep' || inv.profitStatus === 'salaried_staff') return false;
            return true;
          });
        }

        setInvoices(formatted);
      } catch (error: any) {
        console.warn('Supabase invoices fetch warning:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchInvoices();
  }, [user, isAdmin, isAuditor, userMap]);

  const deleteInvoice = async (id: string) => {
    if (window.confirm('Are you sure you want to delete this invoice? This action cannot be undone.')) {
      try {
        const { error } = await supabase.from('invoices').delete().eq('id', id);
        if (error) throw error;
        setInvoices(prev => prev.filter(i => i.id !== id));
        toast.success('Invoice deleted successfully');
      } catch (error: any) {
        toast.error('Failed to delete invoice: ' + (error.message || error));
      }
    }
  };

  // Per-invoice check: partial clearance only locks invoices that were actually cleared,
  // leaving unpaid or missing-proof invoices unlocked so sales agents can still upload proof.
  const isInvoiceAudited = (inv: any): boolean => {
    if (!inv) return false;
    // Unpaid invoices or invoices without proof are never locked for upload
    const isPaid = (inv.status || 'unpaid').toLowerCase() === 'paid';
    const hasProof = Boolean(inv.proofOfPayment && String(inv.proofOfPayment).trim().length > 0);
    if (!isPaid && !inv.auditStatus && !inv.auditorVerified) {
      return false;
    }

    // 1. Direct per-invoice flags
    if (
      inv.auditStatus === 'cleared' ||
      inv.profitStatus === 'cleared' ||
      inv.profitStatus === 'paid' ||
      inv.auditorVerified === true ||
      inv.auditClearedAt ||
      inv.isLocked === true ||
      inv.proofLocked === true
    ) {
      return true;
    }

    // 2. Check weekly_audits clearedInvoiceIds (or legacy week-level clearance only for qualifying invoices)
    const invDate = inv.issueDate || (inv.createdAt ? inv.createdAt.slice(0, 10) : '');
    if (invDate) {
      try {
        const weekKey = getWeekInfo(invDate).weekKey;
        const auditDoc = weeklyAudits[`audit_${weekKey}`];
        if (auditDoc) {
          const repKey = inv.createdBy;
          const repAudit = repKey ? auditDoc.reps?.[repKey] : null;
          if (repAudit) {
            if (Array.isArray(repAudit.clearedInvoiceIds)) {
              return repAudit.clearedInvoiceIds.includes(inv.id);
            }
            // Legacy fallback when clearedInvoiceIds was not recorded: only lock if paid & has proof
            if (isPaid && hasProof && (repAudit.status === 'cleared' || repAudit.status === 'commission_paid')) {
              return true;
            }
          } else if (isPaid && hasProof && (auditDoc.status === 'cleared' || auditDoc.status === 'commission_paid')) {
            return true;
          }
        }
      } catch {
        // Fallback gracefully
      }
    }

    return false;
  };

  const handleMarkPaidClick = (inv: any) => {
    setSelectedInvoiceForPayment(inv);
    setProofFiles([]);
    setProofNote('');
    setShowPaymentModal(true);
  };

  const compressImage = (file: File, maxWidth = 800, quality = 0.7): Promise<string> => {
    return new Promise((resolve, reject) => {
      if (file.type === 'application/pdf') {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target?.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(file);
        return;
      }
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let width = img.width;
          let height = img.height;
          if (width > maxWidth) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          }
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx?.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          resolve(dataUrl);
        };
        img.onerror = reject;
        img.src = e.target?.result as string;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  const handlePaymentProofSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedInvoiceForPayment) return;

    if (proofFiles.length === 0) {
      toast.error('Please select at least one proof of payment file.');
      return;
    }

    const existingProofs = parseInvoiceProofs(selectedInvoiceForPayment);
    if (existingProofs.length + proofFiles.length > MAX_PAYMENT_PROOFS) {
      toast.error(`Maximum of ${MAX_PAYMENT_PROOFS} proof of payment files allowed per invoice.`);
      return;
    }

    setIsSubmittingProof(true);
    try {
      const uploadedItems: ProofItem[] = [];
      let usedDrive = false;
      for (const file of proofFiles) {
        const result = await processProofOfPayment(file);
        if (result.storageType === 'drive') usedDrive = true;
        uploadedItems.push({
          url: result.url,
          id: result.id,
          name: file.name,
          note: proofNote.trim(),
          uploadedAt: new Date().toISOString()
        });
      }

      const combinedProofs = [...existingProofs, ...uploadedItems].slice(0, MAX_PAYMENT_PROOFS);
      const serialized = serializeInvoiceProofs(combinedProofs);

      const updateData = {
        status: 'paid',
        profit_status: selectedInvoiceForPayment.profitStatus && selectedInvoiceForPayment.profitStatus !== 'confirmed' ? selectedInvoiceForPayment.profitStatus : 'unpaid',
        ...serialized.db,
        proof_note: proofNote.trim() || selectedInvoiceForPayment.proofNote || ''
      };

      const { error: supaErr } = await supabase
        .from('invoices')
        .update(updateData)
        .eq('id', selectedInvoiceForPayment.id);

      if (supaErr) throw supaErr;

      setInvoices(prev => prev.map(inv => inv.id === selectedInvoiceForPayment.id ? {
        ...inv,
        status: 'paid',
        profitStatus: updateData.profit_status,
        ...serialized.ui,
        proofNote: updateData.proof_note
      } : inv));

      if (usedDrive) {
        toast.success(`${uploadedItems.length} proof(s) uploaded to Google Drive & invoice marked as paid!`);
      } else {
        toast.success(`${uploadedItems.length} proof(s) saved securely & invoice marked as paid!`);
      }
      setShowPaymentModal(false);
      setProofFiles([]);
      setProofNote('');
    } catch (error: any) {
      toast.error('Failed to save payment proof: ' + (error.message || 'Error'));
    } finally {
      setIsSubmittingProof(false);
    }
  };

  const openProofModal = (inv: any) => {
    setViewingProof(inv);
  };

  const handleAddProofs = async (inv: any, files: File[], note: string) => {
    if (!inv) return;

    if (!isAdmin && isInvoiceAudited(inv)) {
      toast.error('Restricted: After a sales rep has been audited, they are restricted from adding payment proofs.');
      return;
    }

    const existingProofs = parseInvoiceProofs(inv);
    if (existingProofs.length + files.length > MAX_PAYMENT_PROOFS) {
      toast.error(`Maximum of ${MAX_PAYMENT_PROOFS} proofs allowed per invoice.`);
      return;
    }

    try {
      const addedItems: ProofItem[] = [];
      for (const file of files) {
        const result = await processProofOfPayment(file);
        addedItems.push({
          url: result.url,
          id: result.id,
          name: file.name,
          note: note.trim(),
          uploadedAt: new Date().toISOString()
        });
      }

      const combinedProofs = [...existingProofs, ...addedItems].slice(0, MAX_PAYMENT_PROOFS);
      const serialized = serializeInvoiceProofs(combinedProofs);

      const updatePayload: any = {
        ...serialized.db
      };
      if (!inv.proofNote && note.trim()) {
        updatePayload.proof_note = note.trim();
      }

      const { error } = await supabase.from('invoices').update(updatePayload).eq('id', inv.id);
      if (error) throw error;

      const updatedInv = {
        ...inv,
        ...serialized.ui,
        proofNote: updatePayload.proof_note ?? inv.proofNote
      };
      setViewingProof(updatedInv);
      setInvoices(prev => prev.map(i => i.id === inv.id ? updatedInv : i));
      toast.success(`Added ${addedItems.length} payment proof${addedItems.length > 1 ? 's' : ''} (${combinedProofs.length}/${MAX_PAYMENT_PROOFS})!`);
    } catch (err: any) {
      toast.error('Failed to add proof: ' + (err.message || 'Error'));
      throw err;
    }
  };

  const handleUpdateProof = async (inv: any, file: File | null, note: string, proofIndex = 0) => {
    if (!inv) return;

    if (!isAdmin && isInvoiceAudited(inv)) {
      toast.error('Restricted: After a sales rep has been audited, they are restricted from editing the payment proof.');
      return;
    }

    try {
      const existingProofs = parseInvoiceProofs(inv);
      const updatedProofs = [...existingProofs];

      if (file) {
        const result = await processProofOfPayment(file);
        const target = updatedProofs[proofIndex] || { url: '', name: '' };
        updatedProofs[proofIndex] = {
          ...target,
          url: result.url,
          id: result.id,
          name: file.name,
          note: note.trim(),
          uploadedAt: new Date().toISOString()
        };
      } else if (updatedProofs[proofIndex]) {
        updatedProofs[proofIndex] = {
          ...updatedProofs[proofIndex],
          note: note.trim()
        };
      }

      const serialized = serializeInvoiceProofs(updatedProofs);
      const updatePayload: any = {
        ...serialized.db,
        ...(updatedProofs.length <= 1 || proofIndex === 0 ? { proof_note: note.trim() } : {})
      };

      const { error } = await supabase.from('invoices').update(updatePayload).eq('id', inv.id);
      if (error) throw error;
      
      const updatedProof = {
        ...inv,
        ...serialized.ui,
        proofNote: updatedProofs.length <= 1 || proofIndex === 0 ? note.trim() : inv.proofNote
      };
      setViewingProof(updatedProof);
      setInvoices(prev => prev.map(i => i.id === inv.id ? updatedProof : i));
      toast.success('Proof of payment updated successfully!');
    } catch (err: any) {
      toast.error('Failed to update proof: ' + (err.message || 'Error'));
      throw err;
    }
  };

  const handleDeleteProof = async (inv: any, markAsUnpaid = false, proofIndex?: number) => {
    if (!inv) return;

    if (!isAdmin && isInvoiceAudited(inv)) {
      toast.error('Restricted: After a sales rep has been audited, they are restricted from deleting the payment proof.');
      return;
    }

    try {
      const existingProofs = parseInvoiceProofs(inv);
      let remainingProofs: ProofItem[] = [];

      if (proofIndex !== undefined && existingProofs.length > 1 && !markAsUnpaid) {
        remainingProofs = existingProofs.filter((_, idx) => idx !== proofIndex);
      }

      const serialized = serializeInvoiceProofs(remainingProofs);
      const updatePayload: any = {
        ...serialized.db,
        ...(remainingProofs.length === 0 ? { proof_note: '' } : {})
      };

      if (markAsUnpaid) {
        updatePayload.status = 'unpaid';
        updatePayload.profit_status = 'unpaid';
      }

      const { error } = await supabase.from('invoices').update(updatePayload).eq('id', inv.id);
      if (error) throw error;
      
      const updatedInv = {
        ...inv,
        ...serialized.ui,
        ...(remainingProofs.length === 0 ? { proofNote: '' } : {}),
        ...(markAsUnpaid ? { status: 'unpaid', profitStatus: 'unpaid' } : {})
      };

      setInvoices(prev => prev.map(i => i.id === inv.id ? updatedInv : i));

      if (remainingProofs.length > 0) {
        setViewingProof(updatedInv);
        toast.success(`Proof #${(proofIndex ?? 0) + 1} removed.`);
      } else {
        toast.success(markAsUnpaid ? 'Proof deleted and invoice marked as unpaid.' : 'Proof of payment deleted.');
        setViewingProof(null);
      }
    } catch (err: any) {
      toast.error('Failed to delete proof: ' + (err.message || 'Error'));
      throw err;
    }
  };

  const handleToggleVerified = async (inv: any) => {
    if (!isAuditor && !isAdmin) return;
    try {
      const newVerified = !inv.auditorVerified;
      const { error } = await supabase.from('invoices').update({
        auditor_verified: newVerified
      }).eq('id', inv.id);

      if (error) throw error;

      setViewingProof((prev: any) => 
        prev?.id === inv.id 
          ? { ...prev, auditorVerified: newVerified, proofLocked: newVerified } 
          : prev
      );
      setInvoices(prev => prev.map(i => i.id === inv.id ? { ...i, auditorVerified: newVerified } : i));
      toast.success(newVerified ? `Invoice ${inv.invoiceNumber} verified by Auditor` : `Verification removed`);
    } catch (err: any) {
      toast.error('Failed to update verification: ' + (err.message || 'Error'));
    }
  };

  const markProfitStatus = async (id: string, newStatus: string) => {
    try {
      const { error } = await supabase.from('invoices').update({ profit_status: newStatus }).eq('id', id);
      if (error) throw error;
      setInvoices(prev => prev.map(i => i.id === id ? { ...i, profitStatus: newStatus } : i));
      toast.success(`Profit marked as ${newStatus}`);
    } catch (error: any) {
      toast.error('Failed to update profit status: ' + (error.message || error));
    }
  };

  const isOverdue = (invoice: any) => {
    if (invoice.status === 'paid' || !invoice.dueDate) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const due = new Date(invoice.dueDate);
    due.setHours(0, 0, 0, 0);
    return due < today;
  };

  const handleSort = (field: string) => {
    if (sortField === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortOrder('desc');
    }
  };

  const filteredAndSortedInvoices = useMemo(() => {
    let result = [...invoices];

    // Status filter: 'all' | 'paid' | 'unpaid'
    if (statusFilter === 'paid') {
      result = result.filter(inv => (inv.status || '').toLowerCase() === 'paid');
    } else if (statusFilter === 'unpaid') {
      result = result.filter(inv => (inv.status || '').toLowerCase() !== 'paid');
    }

    if (searchTerm) {
      const lower = searchTerm.toLowerCase();
      result = result.filter(inv => {
        const matchInvoice = inv.invoiceNumber?.toLowerCase().includes(lower);
        const matchClient = inv.clientName?.toLowerCase().includes(lower);
        const matchCreator = isAdmin && (
          inv.createdBy?.toLowerCase().includes(lower) || 
          inv.createdByEmail?.toLowerCase().includes(lower)
        );
        return matchInvoice || matchClient || matchCreator;
      });
    }
    
    result.sort((a, b) => {
      let aVal = a[sortField];
      let bVal = b[sortField];
      
      if (sortField === 'grandTotal') {
        aVal = Number(aVal) || 0;
        bVal = Number(bVal) || 0;
      } else {
        aVal = String(aVal || '').toLowerCase();
        bVal = String(bVal || '').toLowerCase();
      }

      if (aVal < bVal) return sortOrder === 'asc' ? -1 : 1;
      if (aVal > bVal) return sortOrder === 'asc' ? 1 : -1;
      return 0;
    });
    
    return result;
  }, [invoices, statusFilter, searchTerm, sortField, sortOrder]);

  const totalPages = Math.ceil(filteredAndSortedInvoices.length / itemsPerPage);
  const currentInvoices = filteredAndSortedInvoices.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const handleExport = () => {
    const dataToExport = filteredAndSortedInvoices.map(inv => ({
      'Invoice Number': inv.invoiceNumber,
      'Client': inv.clientName,
      'Issued By': inv.createdBy,
      'Date': inv.issueDate,
      'Due Date': inv.dueDate,
      'Amount': inv.grandTotal,
      'Status': inv.status
    }));
    exportToCSV(dataToExport, 'invoices.csv');
    toast.success('Exported successfully');
  };

  return (
    <div className="p-4 md:p-8 max-w-6xl mx-auto w-full">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-6">
        <h1 className="text-2xl font-bold">Invoice History</h1>
        <div className="flex items-center gap-3 w-full md:w-auto">
          <div className="relative flex-1 md:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input 
              type="text"
              placeholder={isAdmin ? "Search by client or agent name..." : "Search by invoice # or client..."}
              className="w-full pl-9 pr-4 py-2 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-[#198754] outline-none"
              value={searchTerm}
              onChange={(e) => { setSearchTerm(e.target.value); setCurrentPage(1); }}
            />
          </div>
          {isAdmin && (
            <button onClick={handleExport} className="flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 text-gray-700 rounded-md text-sm font-medium hover:bg-gray-50 transition-colors whitespace-nowrap">
              <Download className="w-4 h-4" />
              Export CSV
            </button>
          )}
          {(isAdmin || isAuditor) && (
            <Link 
              to="/audit" 
              className="flex items-center gap-1.5 px-3.5 py-2 bg-[#0F5132] text-white hover:bg-[#198754] rounded-md text-sm font-semibold transition-colors shadow-xs whitespace-nowrap"
            >
              <ShieldCheck className="w-4 h-4" />
              Weekly Audit &amp; Payouts
            </Link>
          )}
        </div>
      </div>

      {/* Interactive Status Filter Tabs */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-4">
        {!isAuditor ? (
          <div className="flex items-center gap-1.5 bg-gray-100 p-1 rounded-lg border border-gray-200">
            <span className="text-xs font-semibold text-gray-500 pl-2 pr-1 flex items-center gap-1">
              <Filter className="w-3.5 h-3.5" /> Filter:
            </span>
            <button
              type="button"
              onClick={() => { setStatusFilter('all'); setCurrentPage(1); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all flex items-center gap-1.5 ${
                statusFilter === 'all'
                  ? 'bg-white text-gray-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <span>All Invoices</span>
              <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                statusFilter === 'all' ? 'bg-gray-100 text-gray-800' : 'bg-gray-200 text-gray-600'
              }`}>
                {invoices.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => { setStatusFilter('paid'); setCurrentPage(1); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all flex items-center gap-1.5 ${
                statusFilter === 'paid'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Paid</span>
              <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                statusFilter === 'paid' ? 'bg-emerald-700 text-white' : 'bg-emerald-100 text-emerald-800'
              }`}>
                {paidCount}
              </span>
            </button>
            <button
              type="button"
              onClick={() => { setStatusFilter('unpaid'); setCurrentPage(1); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all flex items-center gap-1.5 ${
                statusFilter === 'unpaid'
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Unpaid</span>
              <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                statusFilter === 'unpaid' ? 'bg-amber-700 text-white' : 'bg-amber-100 text-amber-800'
              }`}>
                {unpaidCount}
              </span>
            </button>
          </div>
        ) : (
          <div className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-md flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            Auditor View (Showing {invoices.length} Paid Invoices)
          </div>
        )}

        {/* Filter status indicator & reset */}
        <div className="text-xs text-gray-500 flex items-center gap-2">
          {statusFilter !== 'all' ? (
            <>
              <span>Showing: <strong className="capitalize text-gray-800">{statusFilter}</strong> ({filteredAndSortedInvoices.length})</span>
              <button 
                onClick={() => { setStatusFilter('all'); setCurrentPage(1); }}
                className="text-[#198754] hover:underline font-semibold"
              >
                Reset filter
              </button>
            </>
          ) : (
            <span>Showing: <strong>{filteredAndSortedInvoices.length}</strong> invoices</span>
          )}
        </div>
      </div>
      
      <div className="bg-white rounded-md border border-gray-200 shadow-sm overflow-x-auto">
        <table className="w-full text-left text-sm min-w-[800px]">
          <thead className="bg-gray-50 border-b border-gray-200">
            <tr>
              <th className="px-6 py-4 font-bold text-gray-600 cursor-pointer hover:bg-gray-100 transition-colors" onClick={() => handleSort('invoiceNumber')}>
                <div className="flex items-center gap-1">Invoice # <ArrowUpDown className="w-3 h-3 opacity-50" /></div>
              </th>
              <th className="px-6 py-4 font-bold text-gray-600 cursor-pointer hover:bg-gray-100 transition-colors" onClick={() => handleSort('clientName')}>
                <div className="flex items-center gap-1">Client <ArrowUpDown className="w-3 h-3 opacity-50" /></div>
              </th>
              <th className="px-6 py-4 font-bold text-gray-600 cursor-pointer hover:bg-gray-100 transition-colors" onClick={() => handleSort('createdByEmail')}>
                <div className="flex items-center gap-1">Issued By <ArrowUpDown className="w-3 h-3 opacity-50" /></div>
              </th>
              <th className="px-6 py-4 font-bold text-gray-600 cursor-pointer hover:bg-gray-100 transition-colors" onClick={() => handleSort('issueDate')}>
                <div className="flex items-center gap-1">Date Issued <ArrowUpDown className="w-3 h-3 opacity-50" /></div>
              </th>
              <th className="px-6 py-4 font-bold text-gray-600 cursor-pointer hover:bg-gray-100 transition-colors" onClick={() => handleSort('grandTotal')}>
                <div className="flex items-center gap-1">Amount <ArrowUpDown className="w-3 h-3 opacity-50" /></div>
              </th>
              {canViewCommission && (
                <th className="px-6 py-4 font-bold text-gray-600 cursor-pointer hover:bg-gray-100 transition-colors" onClick={() => handleSort('profitTotal')}>
                  <div className="flex items-center gap-1">Commission <ArrowUpDown className="w-3 h-3 opacity-50" /></div>
                </th>
              )}
              <th className="px-6 py-4 font-bold text-gray-600 cursor-pointer hover:bg-gray-100 transition-colors" onClick={() => handleSort('status')}>
                <div className="flex items-center gap-1">Status <ArrowUpDown className="w-3 h-3 opacity-50" /></div>
              </th>
              <th className="px-6 py-4 font-bold text-gray-600 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {loading ? (
              [...Array(5)].map((_, i) => (
                <tr key={`skeleton-${i}`}>
                  <td className="px-6 py-4"><div className="h-4 bg-gray-200 rounded w-20 animate-pulse"></div></td>
                  <td className="px-6 py-4">
                    <div className="h-4 bg-gray-200 rounded w-32 animate-pulse mb-2"></div>
                    <div className="h-3 bg-gray-100 rounded w-48 animate-pulse"></div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="h-4 bg-gray-200 rounded w-24 animate-pulse mb-2"></div>
                    <div className="h-3 bg-gray-100 rounded w-16 animate-pulse"></div>
                  </td>
                  <td className="px-6 py-4 text-gray-500"><div className="h-4 bg-gray-200 rounded w-24 animate-pulse"></div></td>
                  <td className="px-6 py-4 font-medium"><div className="h-4 bg-gray-200 rounded w-20 animate-pulse"></div></td>
                  {canViewCommission && <td className="px-6 py-4"><div className="h-4 bg-gray-200 rounded w-16 animate-pulse"></div></td>}
                  <td className="px-6 py-4"><div className="h-6 bg-gray-200 rounded-full w-16 animate-pulse"></div></td>
                  <td className="px-6 py-4"><div className="h-6 bg-gray-200 rounded w-full max-w-[120px] ml-auto animate-pulse"></div></td>
                </tr>
              ))
            ) : currentInvoices.length > 0 ? (
              currentInvoices.map(inv => (
                <tr key={inv.id} className="hover:bg-gray-50">
                  <td className="px-6 py-4 font-mono text-gray-600">{inv.invoiceNumber}</td>
                  <td className="px-6 py-4 font-medium text-[#212529]">
                    {inv.clientName}
                    <div className="text-xs text-gray-400 font-normal truncate max-w-[200px]">{inv.clientAddress}</div>
                  </td>
                  <td className="px-6 py-4 text-gray-500">
                     <div className="text-sm font-medium">{inv.createdByEmail || 'Unknown'}</div>
                     <div className="text-xs text-gray-400">@{inv.createdBy || 'unknown'}</div>
                  </td>
                  <td className="px-6 py-4 text-gray-500">{inv.issueDate}</td>
                  <td className="px-6 py-4 font-medium">
                    {inv.currency === 'USD' ? '$' : inv.currency === 'EUR' ? '€' : inv.currency === 'GBP' ? '£' : '₦'}
                    {inv.grandTotal?.toLocaleString()}
                  </td>
                  {canViewCommission && (
                    <td className="px-6 py-4 font-medium">
                      <div className="flex flex-col gap-1 items-start">
                        <span className="text-gray-900 font-bold">₦{(inv.profitTotal || 0).toLocaleString()}</span>
                        <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                           inv.profitStatus === 'paid' ? 'bg-blue-100 text-blue-800' :
                           inv.profitStatus === 'cleared' ? 'bg-emerald-100 text-emerald-800' :
                           inv.profitStatus === 'confirmed' ? 'bg-teal-100 text-teal-800' :
                           inv.profitStatus === 'pending' ? 'bg-orange-100 text-orange-800' :
                           inv.profitStatus === 'salaried_staff' ? 'bg-slate-100 text-slate-700' :
                           'bg-gray-100 text-gray-600'
                        }`}>
                          {inv.profitStatus === 'paid' ? 'COMMISSION PAID' : 
                           inv.profitStatus === 'cleared' ? 'AUDIT CLEARED' : 
                           inv.profitStatus === 'confirmed' ? 'COMMISSION CONFIRMED' : 
                           inv.profitStatus === 'pending' ? 'COMMISSION PENDING' : 
                           inv.profitStatus === 'salaried_staff' ? 'SALARIED STAFF (₦0)' :
                           'COMMISSION UNPAID'}
                        </span>
                        {inv.auditStatus === 'cleared' && inv.profitStatus !== 'paid' && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 flex items-center gap-1">
                            <ShieldCheck className="w-2.5 h-2.5" /> AUDIT CLEARED
                          </span>
                        )}
                      </div>
                    </td>
                  )}
                  <td className="px-6 py-4">
                    <div className="flex flex-col gap-2 items-start">
                      <span className={`px-2 py-1 text-xs font-bold rounded-full ${(inv.status || 'unpaid') === 'paid' ? 'bg-green-100 text-green-800' : 'bg-orange-100 text-orange-800'}`}>
                        {(inv.status || 'unpaid').toUpperCase()}
                      </span>
                      {isOverdue(inv) && (
                        <span className="flex items-center gap-1 text-[10px] font-bold text-red-600 bg-red-50 px-2 py-1 rounded-full border border-red-200">
                          <Clock className="w-3 h-3" /> OVERDUE
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-6 py-4 text-right">
                    <div className="flex justify-end items-center gap-2">
                      <Link to={`/invoice/${inv.id}`} className="inline-block text-sm bg-gray-100 text-gray-600 px-3 py-1 rounded hover:bg-gray-200 transition-colors">
                        View
                      </Link>
                      {(inv.status || 'unpaid').toLowerCase() === 'unpaid' && !inv.proofOfPayment && (isAdmin || inv.createdBy === user?.username) && (
                        <Link 
                          to={`/generator?editId=${inv.id}`}
                          className="inline-block text-sm bg-amber-50 text-amber-800 border border-amber-300 px-3 py-1 rounded hover:bg-amber-100 transition-colors font-medium whitespace-nowrap"
                        >
                          Edit
                        </Link>
                      )}
                      {inv.status === 'unpaid' && (isAdmin || inv.createdBy === user?.username) ? (
                        <button 
                          onClick={() => handleMarkPaidClick(inv)}
                          className="text-sm bg-[#0F5132] text-white px-3 py-1 rounded hover:bg-[#198754] transition-colors whitespace-nowrap"
                        >
                          Mark Paid
                        </button>
                      ) : inv.status === 'paid' ? (
                        <div className="flex items-center gap-2">
                          <Link to={`/receipt/${inv.id}`} className="inline-block text-sm bg-green-100 text-green-800 px-3 py-1 rounded hover:bg-green-200 transition-colors font-semibold whitespace-nowrap">
                            Receipt
                          </Link>
                          {(() => {
                            const proofCount = parseInvoiceProofs(inv).length;
                            if (proofCount > 0) {
                              return (
                                <button
                                  onClick={() => openProofModal(inv)}
                                  className="text-sm bg-blue-50 text-blue-700 px-2.5 py-1 rounded border border-blue-200 hover:bg-blue-100 transition-colors font-medium whitespace-nowrap"
                                >
                                  {proofCount > 1 ? `View Proofs (${proofCount}/3)` : 'View Proof'}
                                </button>
                              );
                            }
                            if (isAdmin || (inv.createdBy === user?.username && !isInvoiceAudited(inv))) {
                              return (
                                <button
                                  onClick={() => handleMarkPaidClick(inv)}
                                  className="text-sm bg-amber-50 text-amber-700 px-2.5 py-1 rounded border border-amber-200 hover:bg-amber-100 transition-colors font-medium whitespace-nowrap"
                                >
                                  + Add Proof
                                </button>
                              );
                            }
                            return null;
                          })()}
                        </div>
                      ) : null}
                      
                      {/* Profit Actions */}
                      {isAdmin && (!inv.profitStatus || inv.profitStatus === 'unpaid') && (
                         <button 
                          onClick={() => markProfitStatus(inv.id, 'pending')}
                          className="text-sm bg-blue-100 text-blue-700 px-3 py-1 rounded hover:bg-blue-200 transition-colors font-semibold whitespace-nowrap"
                        >
                          Pay Profit
                        </button>
                      )}
                      {!isAdmin && (inv.profitStatus === 'pending' || inv.profitStatus === 'paid') && (
                         <button 
                          onClick={() => markProfitStatus(inv.id, 'confirmed')}
                          className="text-sm bg-teal-100 text-teal-700 px-3 py-1 rounded hover:bg-teal-200 transition-colors font-semibold whitespace-nowrap"
                        >
                          Confirm Profit
                        </button>
                      )}
                      {isAdmin && (
                        <button 
                          onClick={() => deleteInvoice(inv.id)}
                          className="text-sm bg-red-100 text-red-600 px-3 py-1 rounded hover:bg-red-200 transition-colors font-semibold flex items-center justify-center"
                          title="Delete Invoice"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={8} className="px-6 py-12 text-center">
                   <div className="flex flex-col items-center justify-center text-gray-500">
                     <FileText className="w-12 h-12 text-gray-300 mb-3" />
                     <p className="text-lg font-medium text-gray-900 mb-1">
                       {searchTerm 
                         ? "No matching invoices found" 
                         : statusFilter === 'paid' 
                           ? "No paid invoices found" 
                           : statusFilter === 'unpaid' 
                             ? "No unpaid invoices found" 
                             : "No invoices generated yet"}
                     </p>
                     <p className="text-sm mb-4">
                       {statusFilter !== 'all' 
                         ? `There are currently no ${statusFilter} invoices matching your criteria.`
                         : "Create your first invoice to get started."}
                     </p>
                     {statusFilter !== 'all' || searchTerm ? (
                       <button
                         onClick={() => { setStatusFilter('all'); setSearchTerm(''); setCurrentPage(1); }}
                         className="bg-gray-100 hover:bg-gray-200 text-gray-800 text-sm font-semibold px-4 py-2 rounded-md transition-colors"
                       >
                         View All Invoices
                       </button>
                     ) : (
                       <Link to="/generator" className="bg-[#198754] text-white px-4 py-2 rounded-md font-medium hover:bg-[#0F5132] transition-colors">
                         Create New Invoice
                       </Link>
                     )}
                   </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between mt-4">
          <div className="text-sm text-gray-500">
            Showing <span className="font-medium">{((currentPage - 1) * itemsPerPage) + 1}</span> to <span className="font-medium">{Math.min(currentPage * itemsPerPage, filteredAndSortedInvoices.length)}</span> of <span className="font-medium">{filteredAndSortedInvoices.length}</span> invoices
          </div>
          <div className="flex items-center gap-1">
            <button 
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
              disabled={currentPage === 1}
              className="p-1 rounded-md border border-gray-300 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button 
              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
              className="p-1 rounded-md border border-gray-300 bg-white text-gray-500 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}

      {/* Payment Proof Upload Modal */}
      {showPaymentModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-md overflow-hidden">
            <div className="flex justify-between items-center p-6 border-b border-gray-200">
              <div>
                <h3 className="text-lg font-bold text-gray-900">Upload Proof of Payment</h3>
                <p className="text-xs text-gray-500 mt-0.5">Up to {MAX_PAYMENT_PROOFS} files supported for installment / bit payments</p>
              </div>
              <button onClick={() => setShowPaymentModal(false)} className="text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handlePaymentProofSubmit} className="p-6 space-y-4">
              <p className="text-sm text-gray-600">
                Upload proof of payment (receipt screenshots or transfer confirmations) for invoice <span className="font-semibold">{selectedInvoiceForPayment?.invoiceNumber}</span>. You can add up to <strong>{MAX_PAYMENT_PROOFS}</strong> proofs.
              </p>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-bold text-gray-600 uppercase">Proof Files (Image / PDF)</label>
                  <span className="text-[11px] font-semibold text-[#0F5132]">{proofFiles.length} / {MAX_PAYMENT_PROOFS} selected</span>
                </div>
                <input 
                  type="file" 
                  multiple
                  disabled={proofFiles.length >= MAX_PAYMENT_PROOFS}
                  accept="image/*,application/pdf"
                  onChange={(e) => {
                    const picked = Array.from(e.target.files || []);
                    if (picked.length === 0) return;
                    const combined = [...proofFiles, ...picked];
                    if (combined.length > MAX_PAYMENT_PROOFS) {
                      toast.error(`Maximum of ${MAX_PAYMENT_PROOFS} proof uploads allowed.`);
                      setProofFiles(combined.slice(0, MAX_PAYMENT_PROOFS));
                    } else {
                      setProofFiles(combined);
                    }
                    e.target.value = '';
                  }}
                  className="w-full text-sm border border-gray-300 rounded p-2 text-gray-500 file:mr-4 file:py-1 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-[#0F5132] file:text-white hover:file:bg-[#198754] disabled:opacity-50"
                />
                {proofFiles.length > 0 && (
                  <div className="mt-2.5 space-y-1.5">
                    {proofFiles.map((file, idx) => (
                      <div key={`${file.name}-${idx}`} className="flex items-center justify-between bg-emerald-50 border border-emerald-200 rounded px-3 py-1.5 text-xs">
                        <span className="font-medium text-emerald-950 truncate pr-2">
                          Proof #{idx + 1}: {file.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => setProofFiles(prev => prev.filter((_, i) => i !== idx))}
                          className="text-red-600 hover:text-red-800 font-bold shrink-0"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {proofFiles.length < MAX_PAYMENT_PROOFS && proofFiles.length > 0 && (
                  <p className="text-[11px] text-gray-500 mt-1.5">
                    Need to attach another installment receipt? Select another file above ({MAX_PAYMENT_PROOFS - proofFiles.length} slot{MAX_PAYMENT_PROOFS - proofFiles.length === 1 ? '' : 's'} left).
                  </p>
                )}
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-600 uppercase mb-1">Payment Reference / Notes (Optional)</label>
                <input 
                  type="text" 
                  value={proofNote}
                  onChange={(e) => setProofNote(e.target.value)}
                  placeholder="e.g. Paid in 2 transfers: Ref TRF123 & TRF456"
                  className="w-full border border-gray-300 rounded p-2 text-sm outline-none focus:border-[#0F5132]"
                />
              </div>
              <div className="flex justify-end gap-3 pt-4 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setShowPaymentModal(false)}
                  className="px-4 py-2 text-sm border border-gray-300 rounded-md font-medium text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingProof || proofFiles.length === 0}
                  className="px-4 py-2 text-sm bg-[#0F5132] text-white rounded-md font-semibold hover:bg-[#198754] transition-colors disabled:opacity-50"
                >
                  {isSubmittingProof ? 'Uploading...' : `Confirm & Mark Paid (${proofFiles.length})`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Proof Viewer & Editor Modal */}
      <ProofViewerModal
        isOpen={Boolean(viewingProof)}
        onClose={() => setViewingProof(null)}
        invoice={viewingProof}
        isAdmin={isAdmin}
        isAuditor={isAuditor}
        currentUsername={user?.username}
        isAudited={viewingProof ? isInvoiceAudited(viewingProof) : false}
        onToggleVerified={handleToggleVerified}
        onAddProofs={handleAddProofs}
        onUpdateProof={handleUpdateProof}
        onDeleteProof={handleDeleteProof}
      />
    </div>
  );
}
