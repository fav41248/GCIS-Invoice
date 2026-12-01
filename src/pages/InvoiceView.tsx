import React, { useEffect, useState } from 'react';
import { useParams, Link, Navigate } from 'react-router-dom';
import { supabase } from '../supabase';
import { useAuth } from '../AuthContext';
import { Printer, ArrowLeft, Eye, Edit3 } from 'lucide-react';
import { PrintModal } from '../components/PrintModal';
import { downloadAsPDF } from '../lib/pdfGenerator';
import { getStaticAccountsForRole } from '../lib/paymentAccounts';
import { ProofViewerModal } from '../components/ProofViewerModal';
import { processProofOfPayment } from '../lib/drive';
import { MAX_PAYMENT_PROOFS, parseInvoiceProofs, serializeInvoiceProofs, ProofItem } from '../lib/proofUtils';
import toast from 'react-hot-toast';

export default function InvoiceView() {
  const { id } = useParams<{ id: string }>();
  const [invoice, setInvoice] = useState<any>(null);
  const [settings, setSettings] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchData = async () => {
      if (!id) return;
      try {
        // 1. Fetch invoice from Supabase
        const { data: invData } = await supabase
          .from('invoices')
          .select('*')
          .eq('id', id)
          .maybeSingle();

        if (invData) {
          // Resolve creator phone & role assigned to user during account creation
          let repPhone = '';
          let repRole = '';
          if (invData.created_by) {
            const { data: creatorUser } = await supabase
              .from('users')
              .select('phone, role')
              .eq('username', invData.created_by)
              .maybeSingle();
            if (creatorUser?.phone) repPhone = creatorUser.phone;
            if (creatorUser?.role) repRole = creatorUser.role;
          }
          if ((!repPhone || !repRole) && invData.created_by_email) {
            const { data: creatorUser2 } = await supabase
              .from('users')
              .select('phone, role')
              .ilike('name', invData.created_by_email)
              .maybeSingle();
            if (!repPhone && creatorUser2?.phone) repPhone = creatorUser2.phone;
            if (!repRole && creatorUser2?.role) repRole = creatorUser2.role;
          }

          setInvoice({
            id: invData.id,
            invoiceNumber: invData.invoice_number,
            clientName: invData.client_name,
            clientAddress: invData.client_address,
            clientEmail: invData.client_email,
            clientPhone: invData.client_phone,
            items: invData.items,
            subtotal: Number(invData.subtotal || 0),
            vatRate: Number(invData.vat_rate || 0),
            vatAmount: Number(invData.vat_amount || 0),
            grandTotal: Number(invData.grand_total || 0),
            wholesaleTotal: Number(invData.wholesale_total || 0),
            profitTotal: Number(invData.profit_total || 0),
            currency: invData.currency,
            status: invData.status,
            profitStatus: invData.profit_status,
            proofOfPayment: invData.proof_of_payment,
            proofOfPaymentId: invData.proof_of_payment_id,
            proofOfPaymentName: invData.proof_of_payment_name,
            proofNote: invData.proof_note,
            auditStatus: invData.audit_status,
            auditorVerified: invData.auditor_verified,
            createdBy: invData.created_by,
            createdByEmail: invData.created_by_email,
            repPhone: repPhone,
            repRole: repRole,
            issueDate: invData.issue_date,
            dueDate: invData.due_date,
            createdAt: invData.created_at
          });
        }
        
        // 2. Fetch settings
        const { data: supaSettings } = await supabase
          .from('settings')
          .select('value')
          .eq('key', 'company')
          .maybeSingle();

        if (supaSettings?.value) {
          setSettings(supaSettings.value);
        }
      } catch (error) {
        console.warn("Error fetching invoice view:", error);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [id]);

  const { user, isAdmin, isAuditor } = useAuth();
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [showProofModal, setShowProofModal] = useState(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);

  const handleToggleVerified = async () => {
    if (!isAuditor && !isAdmin) return;
    try {
      const newVerified = !invoice.auditorVerified;
      await supabase.from('invoices').update({
        auditor_verified: newVerified
      }).eq('id', id!);

      setInvoice((prev: any) => ({
        ...prev,
        auditorVerified: newVerified,
        proofLocked: newVerified
      }));
      toast.success(newVerified ? `Audit match verified` : `Verification removed`);
    } catch (err: any) {
      toast.error('Failed to update verification: ' + (err.message || 'Error'));
    }
  };

  const handleAddProofs = async (inv: any, files: File[], note: string) => {
    if (!inv) return;
    const existingProofs = parseInvoiceProofs(inv);
    if (existingProofs.length + files.length > MAX_PAYMENT_PROOFS) {
      toast.error(`Maximum of ${MAX_PAYMENT_PROOFS} proofs allowed per invoice.`);
      return;
    }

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
    const updatePayload: any = { ...serialized.db };
    if (!inv.proofNote && note.trim()) updatePayload.proof_note = note.trim();

    const { error } = await supabase.from('invoices').update(updatePayload).eq('id', inv.id);
    if (error) throw error;

    setInvoice((prev: any) => ({
      ...prev,
      ...serialized.ui,
      proofNote: updatePayload.proof_note ?? prev.proofNote
    }));
    toast.success(`Added ${addedItems.length} payment proof${addedItems.length > 1 ? 's' : ''}!`);
  };

  const handleUpdateProof = async (inv: any, file: File | null, note: string, proofIndex = 0) => {
    if (!inv) return;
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
      updatedProofs[proofIndex] = { ...updatedProofs[proofIndex], note: note.trim() };
    }

    const serialized = serializeInvoiceProofs(updatedProofs);
    const updatePayload: any = {
      ...serialized.db,
      ...(updatedProofs.length <= 1 || proofIndex === 0 ? { proof_note: note.trim() } : {})
    };

    const { error } = await supabase.from('invoices').update(updatePayload).eq('id', inv.id);
    if (error) throw error;

    setInvoice((prev: any) => ({
      ...prev,
      ...serialized.ui,
      proofNote: updatedProofs.length <= 1 || proofIndex === 0 ? note.trim() : prev.proofNote
    }));
    toast.success('Proof of payment updated successfully!');
  };

  const handleDeleteProof = async (inv: any, markAsUnpaid = false, proofIndex?: number) => {
    if (!inv) return;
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

    setInvoice((prev: any) => ({
      ...prev,
      ...serialized.ui,
      ...(remainingProofs.length === 0 ? { proofNote: '' } : {}),
      ...(markAsUnpaid ? { status: 'unpaid', profitStatus: 'unpaid' } : {})
    }));
    toast.success(
      remainingProofs.length > 0
        ? `Proof #${(proofIndex ?? 0) + 1} removed.`
        : markAsUnpaid
        ? 'Proof deleted and invoice marked as unpaid.'
        : 'Proof of payment deleted.'
    );
  };

  const displayAccounts = React.useMemo(() => {
    if (invoice?.paymentAccounts && invoice.paymentAccounts.length > 0) {
      return invoice.paymentAccounts;
    }
    const role = invoice?.repCategory || invoice?.repRole || (invoice?.profitStatus === 'salaried_staff' ? 'sales_rep' : 'sales_agent');
    return getStaticAccountsForRole(role, settings?.paymentAccounts);
  }, [invoice, settings]);

  if (loading) return <div className="p-8">Loading invoice...</div>;
  if (!invoice) return <div className="p-8 text-red-500">Invoice not found.</div>;

  // Auditor Security Check: Auditor cannot view unpaid invoices or invoices of sales reps
  if (isAuditor) {
    const isPaid = (invoice.status || '').toLowerCase() === 'paid';
    const isSalesRep = invoice.repCategory === 'sales_rep' || invoice.repRole === 'sales_rep' || invoice.profitStatus === 'salaried_staff';
    if (!isPaid || isSalesRep) {
      return (
        <div className="p-8 max-w-lg mx-auto my-12 bg-white rounded-xl border border-red-200 shadow-sm text-center">
          <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-3 text-red-600 font-bold text-xl">
            ✕
          </div>
          <h3 className="text-lg font-bold text-gray-900">Access Restricted</h3>
          <p className="text-sm text-gray-600 mt-2">
            Auditors only have access to paid invoices belonging to sales agents. You do not have permission to view unpaid invoices or invoices of salaried sales reps.
          </p>
          <div className="mt-5">
            <Link to="/audit" className="inline-block px-5 py-2 bg-[#0F5132] text-white rounded-md text-sm font-bold hover:bg-[#198754]">
              Return to Weekly Audit
            </Link>
          </div>
        </div>
      );
    }
  }

  const formatCurrency = (amount: number) => {
    const symbol = invoice.currency === 'NGN' ? '₦' : invoice.currency === 'USD' ? '$' : invoice.currency === 'EUR' ? '€' : invoice.currency === 'GBP' ? '£' : '';
    return `${symbol}${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const formatDate = (dateStr: string) => {
    if (!dateStr) return '';
    return new Date(dateStr).toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });
  };

  
  const handlePrint = () => setShowPrintModal(true);


  return (
    <div className='flex flex-col h-full overflow-hidden'>
      <div className="p-4 bg-white border-b border-gray-200 flex flex-wrap justify-between items-center print:hidden shrink-0 gap-3">
        <Link to="/invoices" className="flex items-center gap-2 text-gray-500 hover:text-gray-900 transition-colors text-sm font-medium">
          <ArrowLeft className="w-4 h-4" /> Back to Invoices
        </Link>
        <div className="flex items-center gap-3">
          {invoice.proofOfPayment && (() => {
            const proofCount = parseInvoiceProofs(invoice).length;
            return (
              <button 
                type="button"
                onClick={() => setShowProofModal(true)} 
                className='bg-blue-50 text-blue-800 border border-blue-200 px-4 py-2 rounded-md font-bold text-sm flex items-center gap-2 hover:bg-blue-100 transition-colors shadow-2xs'
              >
                <Eye className='h-4 w-4 text-blue-700' />
                {proofCount > 1 ? `View Payment Proofs (${proofCount}/${MAX_PAYMENT_PROOFS})` : 'View Payment Proof'}
              </button>
            );
          })()}
          {(invoice.status || 'unpaid').toLowerCase() === 'unpaid' && !invoice.proofOfPayment && (isAdmin || invoice.createdBy === user?.username) && (
            <Link
              to={`/generator?editId=${invoice.id}`}
              className='bg-amber-50 text-amber-800 border border-amber-300 hover:bg-amber-100 px-4 py-2 rounded-md font-bold text-sm flex items-center gap-1.5 transition-colors shadow-2xs'
            >
              <Edit3 className='h-4 w-4 text-amber-700' /> Edit Invoice
            </Link>
          )}
          <button onClick={handlePrint} className='bg-[#0F5132] text-white px-6 py-2 rounded-md font-bold text-sm flex items-center gap-2 hover:bg-[#198754] transition-colors'>
            <Printer className='h-4 w-4' /> Print / Save PDF
          </button>
        </div>
      </div>

      <div className='flex-1 overflow-x-auto overflow-y-auto bg-[#F8F9FA] p-4 flex justify-start lg:justify-center print:p-0 print:overflow-visible print:block print:bg-white'>
        {showPrintModal ? null : (
<div id="invoice-preview" className='@container bg-white w-full max-w-[800px] mx-auto shrink-0 p-4 @2xl:p-10 shadow-sm border border-gray-200 relative print:shadow-none print:border-none print:p-0 print:overflow-visible print:block print:w-full print:min-w-0 print:max-w-none'>
          {/* Center UNPAID Stamp */}
          {invoice?.status === 'unpaid' && (
             <div className='absolute inset-0 flex items-center justify-center pointer-events-none z-10 overflow-hidden'>
               <div className='rotate-[-30deg] opacity-[0.15] border-[6px] border-red-500 text-red-500 px-8 py-4 font-black text-6xl @2xl:text-8xl uppercase tracking-widest rounded-xl'>UNPAID</div>
             </div>
          )}
          {invoice?.status === 'paid' && (
             <div className='absolute inset-0 flex items-center justify-center pointer-events-none z-10 overflow-hidden'>
               <div className='rotate-[-30deg] opacity-[0.15] border-[6px] border-green-500 text-green-500 px-8 py-4 font-black text-6xl @2xl:text-8xl uppercase tracking-widest rounded-xl'>PAID</div>
             </div>
          )}
          
          <div className='flex flex-col @2xl:flex-row justify-between items-start mb-6 @2xl:mb-10 gap-6 @2xl:gap-0'>
            <div className='flex items-center gap-5'>
              <div className='w-32 sm:w-40 h-24 sm:h-32 flex items-center justify-center shrink-0 overflow-hidden'>
                <img 
                  src={settings?.logoUrl || "https://res.cloudinary.com/duwpkzkg1/image/upload/Green_Collar_qf1snd.png"}
                  alt={settings?.name || "Logo"}
                  className="w-full h-full object-contain" 
                  referrerPolicy="no-referrer" crossOrigin="anonymous" 
                  onError={(e) => { 
                    e.currentTarget.src = 'https://picsum.photos/seed/gcis_logo/150/150'; 
                  }} 
                />
              </div>
              <div>
                <h3 className='text-3xl font-black text-[#0F5132] tracking-wider'>INVOICE</h3>
                <p className='text-gray-500 text-[13px] font-mono uppercase mt-1'>Invoice #: {invoice.invoiceNumber}</p>
                <p className='text-gray-500 text-[13px] font-mono uppercase mt-0.5'>Issued By: {invoice.createdByEmail}</p>
              </div>
            </div>
            <div className='text-left @2xl:text-right'>
                <h4 className='font-bold text-lg text-[#212529]'>{settings?.name || 'Green Collar Integrated Services'}</h4>
              <p className='text-sm text-gray-500 whitespace-pre-wrap'>{settings?.address || '12 Industrial Way, Ikeja\nLagos, Nigeria'}</p>
              {settings?.email && <p className='text-sm text-[#0F5132] font-medium mt-1'>{settings.email}</p>}
              {(invoice.repPhone || settings?.phone) && <p className='text-sm text-gray-500 mt-1'>{invoice.repPhone || settings?.phone}</p>}
            </div>
          </div>
          
          <div className='grid grid-cols-2 gap-8 mb-10'>
            <div className='p-5 bg-[#F8F9FA] rounded-md border-l-4 border-[#0F5132] print:border-[#0F5132] print:bg-gray-50'>
              <h5 className='text-xs font-bold text-gray-400 uppercase mb-2 tracking-wider'>Billed To:</h5>
              <p className='font-bold text-base text-[#212529]'>{invoice.clientName || 'Client Name'}</p>
              {invoice.clientAddress && <p className='text-sm text-gray-600 whitespace-pre-wrap mt-1'>{invoice.clientAddress}</p>}
              {invoice.clientPhone && <p className='text-sm text-[#0F5132] font-medium mt-1'>Tel: {invoice.clientPhone}</p>}
            </div>
            <div className='flex justify-start @2xl:justify-end gap-6 @2xl:gap-12 items-center w-full @2xl:w-auto'>
              <div className='text-left @2xl:text-right'>
                  <h5 className='text-xs font-bold text-gray-400 uppercase mb-2 tracking-wider'>Issue Date:</h5>
                <p className='text-sm font-semibold text-[#212529]'>{formatDate(invoice.issueDate) || '-'}</p>
              </div>
              <div className='text-left @2xl:text-right'>
                  <h5 className='text-xs font-bold text-gray-400 uppercase mb-2 tracking-wider'>Due Date:</h5>
                <p className='text-sm font-semibold text-[#212529]'>{formatDate(invoice.dueDate) || '-'}</p>
              </div>
            </div>
          </div>

          <div className='overflow-x-auto w-full'><table className='w-full text-left text-sm mb-8 min-w-[600px] @2xl:min-w-full'>
            <thead className='border-b-2 border-gray-200'>
              <tr>
                <th className='py-4 text-xs font-bold text-gray-500 uppercase w-12 min-w-[3rem]'>S/N</th>
                <th className='py-4 text-xs font-bold text-gray-500 uppercase'>Item Description</th>
                <th className='py-4 text-xs font-bold text-gray-500 uppercase text-center w-20 min-w-[5rem]'>Qty</th>
                <th className='py-4 text-xs font-bold text-gray-500 uppercase text-right w-28 min-w-[7rem]'>Price</th>
                <th className='py-4 text-xs font-bold text-gray-500 uppercase text-right w-32 min-w-[8rem]'>Total</th>
              </tr>
            </thead>
            <tbody className='divide-y divide-gray-100'>
              {invoice.items && invoice.items.length > 0 ? invoice.items.map((item: any, index: number) => (
                <tr key={item.id || index}>
                  <td className='py-4 text-gray-500 font-mono text-xs'>
                    {item.displayId || (index + 1).toString().padStart(2, '0')}
                  </td>
                  <td className='py-4 font-medium text-[#212529]'>
                    {item.description}
                  </td>
                  <td className='py-4 text-center font-medium'>
                    {item.qty}
                  </td>
                  <td className='py-4 text-right text-gray-600'>
                    {formatCurrency(item.price)}
                  </td>
                  <td className='py-4 text-right font-bold text-[#212529]'>{formatCurrency(item.total)}</td>
                </tr>
              )) : (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-gray-400 italic">No items found in this invoice.</td>
                </tr>
              )}
            </tbody>
            </table></div>

          <div className='flex flex-col @2xl:flex-row justify-between items-start pt-6 mt-4 gap-8 @2xl:gap-0'>
            <div className='w-full @2xl:w-1/2 @2xl:pr-8'>
              {(invoice.paymentNotes || (displayAccounts && displayAccounts.length > 0)) && (
                <>
                  <h5 className='text-xs font-bold text-gray-400 uppercase mb-3 tracking-wider'>Payment Info & Notes</h5>
                  {displayAccounts && displayAccounts.length > 0 && (
                    <div className="space-y-2 mb-4">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {displayAccounts.map((acc: any) => (
                          <div key={acc.id || acc.accountNumber} className="bg-gray-50 p-3 rounded border border-gray-100 text-sm">
                            <p className="font-bold text-[#0F5132]">{acc.bankName}</p>
                            <p className="text-gray-600 font-mono mt-0.5">{acc.accountNumber}</p>
                            <p className="text-gray-500 text-xs mt-0.5">{acc.accountName}</p>
                          </div>
                        ))}
                      </div>
                      <div className="p-2.5 bg-amber-50/80 border border-amber-200 rounded text-xs text-amber-900 font-medium leading-relaxed">
                        ⚠️ <strong>Please only pay to any of the accounts above. Do not pay to any other account aside from these.</strong>
                      </div>
                    </div>
                  )}
                  {invoice.paymentNotes && <p className='text-sm text-gray-600 whitespace-pre-wrap leading-relaxed'>{invoice.paymentNotes}</p>}
                </>
              )}
              <div className="mt-6 pt-4 border-t border-gray-100 text-xs text-gray-500 italic">Please note: All payments are non-refundable once the order has been confirmed.</div>
            </div>
            <div className='w-full @2xl:w-72 space-y-3 shrink-0'>
              <div className='flex justify-between text-sm'>
                <span className='text-gray-500'>Subtotal</span>
                <span className='font-semibold'>{formatCurrency(invoice.subtotal || 0)}</span>
              </div>
              {invoice.vatRate > 0 && (
                <div className='flex justify-between text-sm'>
                  <span className='text-gray-500'>VAT ({invoice.vatRate}%)</span>
                  <span className='font-semibold'>{formatCurrency(invoice.vatAmount || 0)}</span>
                </div>
              )}
              <div className='flex justify-between text-xl pt-4 border-t-2 border-gray-200'>
                <span className='font-black text-[#0F5132]'>Grand Total</span>
                <span className='font-black text-[#0F5132]'>{formatCurrency(invoice.grandTotal || 0)}</span>
              </div>
            </div>
          </div>

        </div>
)}
      
      </div>
<PrintModal 
        isOpen={showPrintModal} 
        onClose={() => setShowPrintModal(false)}
        isGenerating={isGeneratingPdf}
        onDownloadPdf={async () => {
          setIsGeneratingPdf(true);
          await downloadAsPDF('invoice-preview', `Invoice_${invoice?.invoiceNumber || id}.pdf`);
          setIsGeneratingPdf(false);
        }}
      >
        <div id="invoice-preview" className='@container bg-white w-full max-w-[800px] mx-auto shrink-0 p-4 @2xl:p-10 shadow-sm border border-gray-200 relative print:shadow-none print:border-none print:p-0 print:overflow-visible print:block print:w-full print:min-w-0 print:max-w-none'>
          {/* Center UNPAID Stamp */}
          {invoice?.status === 'unpaid' && (
             <div className='absolute inset-0 flex items-center justify-center pointer-events-none z-10 overflow-hidden'>
               <div className='rotate-[-30deg] opacity-[0.15] border-[6px] border-red-500 text-red-500 px-8 py-4 font-black text-6xl @2xl:text-8xl uppercase tracking-widest rounded-xl'>UNPAID</div>
             </div>
          )}
          {invoice?.status === 'paid' && (
             <div className='absolute inset-0 flex items-center justify-center pointer-events-none z-10 overflow-hidden'>
               <div className='rotate-[-30deg] opacity-[0.15] border-[6px] border-green-500 text-green-500 px-8 py-4 font-black text-6xl @2xl:text-8xl uppercase tracking-widest rounded-xl'>PAID</div>
             </div>
          )}
          
          <div className='flex flex-col @2xl:flex-row justify-between items-start mb-6 @2xl:mb-10 gap-6 @2xl:gap-0'>
            <div className='flex items-center gap-5'>
              <div className='w-32 sm:w-40 h-24 sm:h-32 flex items-center justify-center shrink-0 overflow-hidden'>
                <img 
                  src={settings?.logoUrl || "https://res.cloudinary.com/duwpkzkg1/image/upload/Green_Collar_qf1snd.png"}
                  alt={settings?.name || "Logo"}
                  className="w-full h-full object-contain" 
                  referrerPolicy="no-referrer" crossOrigin="anonymous" 
                  onError={(e) => { 
                    e.currentTarget.src = 'https://picsum.photos/seed/gcis_logo/150/150'; 
                  }} 
                />
              </div>
              <div>
                <h3 className='text-3xl font-black text-[#0F5132] tracking-wider'>INVOICE</h3>
                <p className='text-gray-500 text-[13px] font-mono uppercase mt-1'>Invoice #: {invoice.invoiceNumber}</p>
                <p className='text-gray-500 text-[13px] font-mono uppercase mt-0.5'>Issued By: {invoice.createdByEmail}</p>
              </div>
            </div>
            <div className='text-left @2xl:text-right'>
                <h4 className='font-bold text-lg text-[#212529]'>{settings?.name || 'Green Collar Integrated Services'}</h4>
              <p className='text-sm text-gray-500 whitespace-pre-wrap'>{settings?.address || '12 Industrial Way, Ikeja\nLagos, Nigeria'}</p>
              {settings?.email && <p className='text-sm text-[#0F5132] font-medium mt-1'>{settings.email}</p>}
              {(invoice.repPhone || settings?.phone) && <p className='text-sm text-gray-500 mt-1'>{invoice.repPhone || settings?.phone}</p>}
            </div>
          </div>
          
          <div className='grid grid-cols-2 gap-8 mb-10'>
            <div className='p-5 bg-[#F8F9FA] rounded-md border-l-4 border-[#0F5132] print:border-[#0F5132] print:bg-gray-50'>
              <h5 className='text-xs font-bold text-gray-400 uppercase mb-2 tracking-wider'>Billed To:</h5>
              <p className='font-bold text-base text-[#212529]'>{invoice.clientName || 'Client Name'}</p>
              {invoice.clientAddress && <p className='text-sm text-gray-600 whitespace-pre-wrap mt-1'>{invoice.clientAddress}</p>}
            </div>
            <div className='flex justify-start @2xl:justify-end gap-6 @2xl:gap-12 items-center w-full @2xl:w-auto'>
              <div className='text-left @2xl:text-right'>
                  <h5 className='text-xs font-bold text-gray-400 uppercase mb-2 tracking-wider'>Issue Date:</h5>
                <p className='text-sm font-semibold text-[#212529]'>{formatDate(invoice.issueDate) || '-'}</p>
              </div>
              <div className='text-left @2xl:text-right'>
                  <h5 className='text-xs font-bold text-gray-400 uppercase mb-2 tracking-wider'>Due Date:</h5>
                <p className='text-sm font-semibold text-[#212529]'>{formatDate(invoice.dueDate) || '-'}</p>
              </div>
            </div>
          </div>

          <div className='overflow-x-auto w-full'><table className='w-full text-left text-sm mb-8 min-w-[600px] @2xl:min-w-full'>
            <thead className='border-b-2 border-gray-200'>
              <tr>
                <th className='py-4 text-xs font-bold text-gray-500 uppercase w-12 min-w-[3rem]'>S/N</th>
                <th className='py-4 text-xs font-bold text-gray-500 uppercase'>Item Description</th>
                <th className='py-4 text-xs font-bold text-gray-500 uppercase text-center w-20 min-w-[5rem]'>Qty</th>
                <th className='py-4 text-xs font-bold text-gray-500 uppercase text-right w-28 min-w-[7rem]'>Price</th>
                <th className='py-4 text-xs font-bold text-gray-500 uppercase text-right w-32 min-w-[8rem]'>Total</th>
              </tr>
            </thead>
            <tbody className='divide-y divide-gray-100'>
              {invoice.items && invoice.items.length > 0 ? invoice.items.map((item: any, index: number) => (
                <tr key={item.id || index}>
                  <td className='py-4 text-gray-500 font-mono text-xs'>
                    {item.displayId || (index + 1).toString().padStart(2, '0')}
                  </td>
                  <td className='py-4 font-medium text-[#212529]'>
                    {item.description}
                  </td>
                  <td className='py-4 text-center font-medium'>
                    {item.qty}
                  </td>
                  <td className='py-4 text-right text-gray-600'>
                    {formatCurrency(item.price)}
                  </td>
                  <td className='py-4 text-right font-bold text-[#212529]'>{formatCurrency(item.total)}</td>
                </tr>
              )) : (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-gray-400 italic">No items found in this invoice.</td>
                </tr>
              )}
            </tbody>
            </table></div>

          <div className='flex flex-col @2xl:flex-row justify-between items-start pt-6 mt-4 gap-8 @2xl:gap-0'>
            <div className='w-full @2xl:w-1/2 @2xl:pr-8'>
              {(invoice.paymentNotes || (displayAccounts && displayAccounts.length > 0)) && (
                <>
                  <h5 className='text-xs font-bold text-gray-400 uppercase mb-3 tracking-wider'>Payment Info & Notes</h5>
                  {displayAccounts && displayAccounts.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
                      {displayAccounts.map((acc: any) => (
                        <div key={acc.id || acc.accountNumber} className="bg-gray-50 p-3 rounded border border-gray-100 text-sm">
                          <p className="font-bold text-[#0F5132]">{acc.bankName}</p>
                          <p className="text-gray-600 font-mono mt-0.5">{acc.accountNumber}</p>
                          <p className="text-gray-500 text-xs mt-0.5">{acc.accountName}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  {invoice.paymentNotes && <p className='text-sm text-gray-600 whitespace-pre-wrap leading-relaxed'>{invoice.paymentNotes}</p>}
                </>
              )}
              <div className="mt-6 pt-4 border-t border-gray-100 text-xs text-gray-500 italic">Please note: All payments are non-refundable once the order has been confirmed.</div>
            </div>
            <div className='w-full @2xl:w-72 space-y-3 shrink-0'>
              <div className='flex justify-between text-sm'>
                <span className='text-gray-500'>Subtotal</span>
                <span className='font-semibold'>{formatCurrency(invoice.subtotal || 0)}</span>
              </div>
              {invoice.vatRate > 0 && (
                <div className='flex justify-between text-sm'>
                  <span className='text-gray-500'>VAT ({invoice.vatRate}%)</span>
                  <span className='font-semibold'>{formatCurrency(invoice.vatAmount || 0)}</span>
                </div>
              )}
              <div className='flex justify-between text-xl pt-4 border-t-2 border-gray-200'>
                <span className='font-black text-[#0F5132]'>Grand Total</span>
                <span className='font-black text-[#0F5132]'>{formatCurrency(invoice.grandTotal || 0)}</span>
              </div>
            </div>
          </div>
        </div>
      </PrintModal>

      {/* Proof of Payment Viewer Modal */}
      <ProofViewerModal
        isOpen={showProofModal}
        onClose={() => setShowProofModal(false)}
        invoice={invoice}
        isAdmin={isAdmin}
        isAuditor={isAuditor}
        currentUsername={user?.username}
        isAudited={Boolean(
          invoice?.auditStatus === 'cleared' || 
          invoice?.auditorVerified || 
          invoice?.isLocked || 
          invoice?.proofLocked
        )}
        onToggleVerified={handleToggleVerified}
        onAddProofs={handleAddProofs}
        onUpdateProof={handleUpdateProof}
        onDeleteProof={handleDeleteProof}
      />
    </div>
  );
}
