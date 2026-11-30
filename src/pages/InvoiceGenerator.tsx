import React, { useState, useMemo, useEffect, useRef } from 'react';
import { CheckCircle2, Printer, Save, AlertCircle, Lock, Building2, RotateCcw, Edit3, X, Trash2 } from 'lucide-react';
import { supabase } from '../supabase';
import { useAuth } from '../AuthContext';
import toast from 'react-hot-toast';
import { useNavigate, Navigate, useLocation } from 'react-router-dom';
import { PrintModal } from '../components/PrintModal';
import { downloadAsPDF } from '../lib/pdfGenerator';
import { getStaticAccountsForRole, STATIC_ACCOUNTS_PRESETS, PaymentAccount } from '../lib/paymentAccounts';
import { compressFileToDataUrl } from '../lib/drive';

export default function InvoiceGenerator() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, isAuditor, isSalesRep, isSalesAgent, isAdmin } = useAuth();

  if (isAuditor) {
    return <Navigate to="/" replace />;
  }

  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const editId = searchParams.get('editId');

  const [editingInvoiceId, setEditingInvoiceId] = useState<string | null>(null);
  const [creatorPhone, setCreatorPhone] = useState<string>(user?.phone || '');
  const [creatorDisplayName, setCreatorDisplayName] = useState<string>(user?.name || '');
  const [hasRestoredDraft, setHasRestoredDraft] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);

  const [rawInput, setRawInput] = useState('');
  const [clients, setClients] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [companySettings, setCompanySettings] = useState<any>(null);
  const [selectedClientId, setSelectedClientId] = useState('');
  const [billTo, setBillTo] = useState('');
  const [billToAddress, setBillToAddress] = useState('');
  const [billToPhone, setBillToPhone] = useState('');
  
  const [invoiceNumber, setInvoiceNumber] = useState(`INV-${new Date().getFullYear()}-0001`);

  // Fetch creator phone from users table if not already populated
  useEffect(() => {
    if (user?.username) {
      supabase.from('users').select('phone, name').eq('username', user.username).maybeSingle().then(({ data }) => {
        if (data?.phone) setCreatorPhone(data.phone);
        if (data?.name && !editingInvoiceId) setCreatorDisplayName(data.name);
      });
    }
  }, [user?.username, editingInvoiceId]);

  useEffect(() => {
    // Only generate a new sequential invoice number if not editing an existing invoice
    if (editId) return;

    const fetchLatestInvoiceNumber = async () => {
      try {
        const currentYear = new Date().getFullYear();
        const { data } = await supabase
          .from('invoices')
          .select('invoice_number')
          .order('created_at', { ascending: false })
          .limit(1);
        
        let nextNumber = 1;
        if (data && data.length > 0) {
          const lastNumberStr = data[0].invoice_number || '';
          const parts = lastNumberStr.split('-');
          if (parts.length === 3 && parts[1] === currentYear.toString()) {
            nextNumber = parseInt(parts[2], 10) + 1;
          }
        }
        
        const formattedNumber = String(nextNumber).padStart(4, '0');
        setInvoiceNumber(`INV-${currentYear}-${formattedNumber}`);
      } catch (error) {
        console.error("Error fetching latest invoice number:", error);
      }
    };
    fetchLatestInvoiceNumber();
  }, [editId]);

  const [issueDate, setIssueDate] = useState(new Date().toISOString().split('T')[0]);
  const [dueDate, setDueDate] = useState(new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]);
  const [currency, setCurrency] = useState('NGN');
  const [vatRate, setVatRate] = useState(0);
  const [notes, setNotes] = useState('');
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const isPrinting = showPrintModal;
  const [savedDocId, setSavedDocId] = useState<string | null>(null);

  const [productSearch, setProductSearch] = useState('');
  const [showProductDropdown, setShowProductDropdown] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [manualItems, setManualItems] = useState<any[]>([]);
  const [manualDesc, setManualDesc] = useState('');
  const [manualQty, setManualQty] = useState(0);
  const [manualPrice, setManualPrice] = useState('');

  const [itemOverrides, setItemOverrides] = useState<Record<string, {description?: string, qty?: number, price?: number}>>({});
  const [deletedItems, setDeletedItems] = useState<Set<string>>(new Set());

  const userRole = isSalesRep || user?.role === 'sales_rep' 
    ? 'sales_rep' 
    : (isSalesAgent || user?.role === 'sales_agent' || user?.role === 'sales') 
    ? 'sales_agent' 
    : user?.role;
  const isStaticRole = userRole === 'sales_rep' || userRole === 'sales_agent';
  const isSalesUser = !isAdmin;
  const isSalesAgentEditing = Boolean(editingInvoiceId || editId) && userRole === 'sales_agent' && !isAdmin;
  const isProductNameLocked = isSalesUser || isSalesAgentEditing;

  const staticAccounts = useMemo(() => {
    return getStaticAccountsForRole(userRole, companySettings?.paymentAccounts);
  }, [userRole, companySettings?.paymentAccounts]);

  const activePaymentAccounts = useMemo(() => {
    if (isStaticRole && !isAdmin) {
      return staticAccounts;
    }
    if (selectedAccounts.length > 0 && companySettings?.paymentAccounts) {
      const filtered = companySettings.paymentAccounts.filter((a: any) => selectedAccounts.includes(a.id));
      if (filtered.length > 0) return filtered;
    }
    return staticAccounts;
  }, [isStaticRole, isAdmin, staticAccounts, selectedAccounts, companySettings?.paymentAccounts]);

  const loadPresetAccounts = (targetRole: 'sales_rep' | 'sales_agent') => {
    const preset = getStaticAccountsForRole(targetRole, companySettings?.paymentAccounts);
    setSelectedAccounts(preset.map((a: any) => a.id));
    toast.success(`Loaded ${targetRole === 'sales_rep' ? 'Sales Rep' : 'Sales Agent'} defaults`);
  };

  // Restore Draft on mount if not in edit mode
  useEffect(() => {
    if (editId) return;
    if (!user?.username) return;

    try {
      const draftKey = `gcis_invoice_draft_${user.username}`;
      const saved = localStorage.getItem(draftKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && (parsed.billTo || (parsed.manualItems && parsed.manualItems.length > 0) || parsed.notes || parsed.rawInput)) {
          if (parsed.billTo) setBillTo(parsed.billTo);
          if (parsed.billToAddress) setBillToAddress(parsed.billToAddress);
          if (parsed.billToPhone) setBillToPhone(parsed.billToPhone);
          if (parsed.selectedClientId) setSelectedClientId(parsed.selectedClientId);
          if (parsed.issueDate) setIssueDate(parsed.issueDate);
          if (parsed.dueDate) setDueDate(parsed.dueDate);
          if (parsed.currency) setCurrency(parsed.currency);
          if (parsed.vatRate !== undefined) setVatRate(parsed.vatRate);
          if (parsed.notes) setNotes(parsed.notes);
          if (parsed.manualItems && Array.isArray(parsed.manualItems)) setManualItems(parsed.manualItems);
          if (parsed.rawInput) setRawInput(parsed.rawInput);
          if (parsed.selectedAccounts && Array.isArray(parsed.selectedAccounts)) setSelectedAccounts(parsed.selectedAccounts);
          if (parsed.itemOverrides) setItemOverrides(parsed.itemOverrides);
          setDraftSavedAt(parsed.savedAt || 'earlier session');
          setHasRestoredDraft(true);
        }
      }
    } catch (e) {
      console.warn("Could not parse saved draft:", e);
    }
  }, [editId, user?.username]);

  // Debounced Auto-Save Draft to localStorage (only when not in editId mode)
  useEffect(() => {
    if (editId || editingInvoiceId) return;
    if (!user?.username) return;

    const hasContent = Boolean(
      billTo.trim() || 
      manualItems.length > 0 || 
      rawInput.trim() || 
      notes.trim() || 
      billToAddress.trim() || 
      billToPhone.trim()
    );

    if (!hasContent) return;

    const timer = setTimeout(() => {
      try {
        const draftKey = `gcis_invoice_draft_${user.username}`;
        const draftData = {
          selectedClientId,
          billTo,
          billToAddress,
          billToPhone,
          issueDate,
          dueDate,
          currency,
          vatRate,
          notes,
          manualItems,
          rawInput,
          selectedAccounts,
          itemOverrides,
          savedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        };
        localStorage.setItem(draftKey, JSON.stringify(draftData));
        setDraftSavedAt(draftData.savedAt);
      } catch (err) {
        console.warn("Failed to auto-save draft:", err);
      }
    }, 600);

    return () => clearTimeout(timer);
  }, [
    editId,
    editingInvoiceId,
    user?.username,
    selectedClientId,
    billTo,
    billToAddress,
    billToPhone,
    issueDate,
    dueDate,
    currency,
    vatRate,
    notes,
    manualItems,
    rawInput,
    selectedAccounts,
    itemOverrides
  ]);

  const handleDiscardDraft = () => {
    if (user?.username) {
      localStorage.removeItem(`gcis_invoice_draft_${user.username}`);
    }
    setBillTo('');
    setBillToAddress('');
    setBillToPhone('');
    setSelectedClientId('');
    setManualItems([]);
    setRawInput('');
    setItemOverrides({});
    setDeletedItems(new Set());
    setNotes('');
    setVatRate(0);
    setHasRestoredDraft(false);
    setDraftSavedAt(null);
    toast.success('Draft cleared. Starting fresh invoice.');
  };

  useEffect(() => {
    const fetchData = async () => {
      try {
        if (!user) return;

        // 1. Fetch clients, client_creators mapping, and user's invoices from Supabase
        const myUsername = (user.username || '').toLowerCase().trim();
        const [clientsRes, creatorsRes, userInvoicesRes] = await Promise.all([
          supabase.from('clients').select('*').order('name', { ascending: true }),
          supabase.from('settings').select('value').eq('key', 'client_creators').maybeSingle(),
          isAdmin
            ? Promise.resolve({ data: [] as any[] })
            : supabase
                .from('invoices')
                .select('client_id, client_name, client_address, client_phone, client_email, created_by, created_at')
                .eq('created_by', user.username)
                .order('created_at', { ascending: true })
        ]);

        const registeredClients = clientsRes.data || [];
        const storedCreators: Record<string, string> = creatorsRes.data?.value || {};
        const userInvoices = userInvoicesRes.data || [];

        let availableClients: any[] = [];

        if (isAdmin) {
          availableClients = registeredClients;
        } else {
          const userClientsMap = new Map<string, any>();

          // A. Clients explicitly registered/assigned to this user
          registeredClients.forEach((c: any) => {
            const owner = (storedCreators[c.id] || '').toLowerCase().trim();
            if (owner === myUsername) {
              const key = (c.name || '').trim().toLowerCase();
              if (key) {
                userClientsMap.set(key, {
                  ...c,
                  createdBy: myUsername
                });
              }
            }
          });

          // B. Clients from invoices previously created by this user
          userInvoices.forEach((inv: any) => {
            const key = (inv.client_name || '').trim().toLowerCase();
            if (!key) return;

            const existing = userClientsMap.get(key);
            if (existing) {
              if (!existing.phone && inv.client_phone) existing.phone = inv.client_phone;
              if (!existing.address && inv.client_address) existing.address = inv.client_address;
              if (!existing.email && inv.client_email) existing.email = inv.client_email;
            } else {
              const matchingReg = registeredClients.find((c: any) => {
                const cOwner = (storedCreators[c.id] || '').toLowerCase().trim();
                const nameMatch = (c.name || '').trim().toLowerCase() === key;
                return nameMatch && (!cOwner || cOwner === myUsername);
              });

              userClientsMap.set(key, {
                id: matchingReg?.id || `client_inv_${key.replace(/[^a-z0-9]/g, '_')}`,
                name: matchingReg?.name || inv.client_name,
                email: matchingReg?.email || inv.client_email || '',
                phone: matchingReg?.phone || inv.client_phone || '',
                address: matchingReg?.address || inv.client_address || '',
                created_at: matchingReg?.created_at || inv.created_at,
                createdBy: myUsername
              });
            }
          });

          availableClients = Array.from(userClientsMap.values()).sort((a, b) =>
            (a.name || '').localeCompare(b.name || '')
          );
        }

        setClients(availableClients);

        // Pre-select client if passed via URL (only if not editing)
        const preselectedClientId = searchParams.get('clientId');
        if (preselectedClientId && !editId) {
          const matched = availableClients.find((c: any) => c.id === preselectedClientId);
          if (matched) {
            setSelectedClientId(matched.id);
            setBillTo(matched.name || '');
            setBillToAddress(matched.address || '');
            setBillToPhone(matched.phone || '');
          }
        }

        // 2. Fetch products from Supabase
        const { data: supaProducts } = await supabase
          .from('products')
          .select('*')
          .order('name', { ascending: true });

        if (supaProducts) {
          const formattedProducts = supaProducts.map((p: any) => ({
            id: p.id,
            name: p.name,
            description: p.description,
            category: p.category,
            price: Number(p.price || 0),
            wholesalePriceBronze: p.wholesale_price_bronze !== null ? Number(p.wholesale_price_bronze) : null,
            wholesalePriceSilver: p.wholesale_price_silver !== null ? Number(p.wholesale_price_silver) : null,
            wholesalePriceGold: p.wholesale_price_gold !== null ? Number(p.wholesale_price_gold) : null,
            available: p.available !== false,
            imageUrl: p.image_url || ''
          }));
          setProducts(formattedProducts);
        }
        
        // 3. Fetch company settings from Supabase
        const { data: supaSettings } = await supabase
          .from('settings')
          .select('value')
          .eq('key', 'company')
          .maybeSingle();

        if (supaSettings?.value) {
          setCompanySettings(supaSettings.value);
          if (!editId) {
            const initialStatic = getStaticAccountsForRole(userRole, supaSettings.value.paymentAccounts);
            if (initialStatic && initialStatic.length > 0) {
              setSelectedAccounts(initialStatic.map((a: any) => a.id));
            } else if (supaSettings.value.paymentAccounts && supaSettings.value.paymentAccounts.length > 0) {
              setSelectedAccounts([supaSettings.value.paymentAccounts[0].id]);
            }
          }
        }

        // 4. Handle Edit Mode if editId is provided
        if (editId) {
          const { data: invToEdit, error: invErr } = await supabase
            .from('invoices')
            .select('*')
            .eq('id', editId)
            .maybeSingle();

          if (invErr || !invToEdit) {
            toast.error('Invoice to edit was not found.');
            navigate('/invoices');
            return;
          }

          // Security check: Once marked as paid and proof of payment is uploaded, editing is locked
          const isPaid = (invToEdit.status || '').toLowerCase() === 'paid';
          const hasProof = Boolean(invToEdit.proof_of_payment);
          if (isPaid || hasProof) {
            toast.error('This invoice has been marked as paid or has payment proof uploaded, and cannot be edited.', { duration: 5000 });
            navigate(`/invoice/${editId}`);
            return;
          }

          // Security check: Only the creator of the invoice or an admin can edit
          if (!isAdmin && invToEdit.created_by !== user.username) {
            toast.error('Permission denied: You can only edit unpaid invoices that you created.');
            navigate('/invoices');
            return;
          }

          setEditingInvoiceId(invToEdit.id);
          setInvoiceNumber(invToEdit.invoice_number);
          setSelectedClientId(invToEdit.client_id || 'custom');
          setBillTo(invToEdit.client_name || '');
          setBillToAddress(invToEdit.client_address || '');
          setBillToPhone(invToEdit.client_phone || '');
          setIssueDate(invToEdit.issue_date || new Date().toISOString().split('T')[0]);
          setDueDate(invToEdit.due_date || new Date().toISOString().split('T')[0]);
          setCurrency(invToEdit.currency || 'NGN');
          setVatRate(Number(invToEdit.vat_rate || 0));
          setNotes(invToEdit.proof_note || '');
          const loadedItems = Array.isArray(invToEdit.items)
            ? invToEdit.items.map((item: any, idx: number) => ({
                ...item,
                id: item.id ? `${item.id}_${idx}` : `existing_${idx}_${Date.now()}`,
                qty: Number(item.qty ?? 0),
                price: Number(item.price ?? 0),
                description: item.description || '',
                isExisting: true
              }))
            : [];
          setManualItems(loadedItems);
          setRawInput('');
          setItemOverrides({});
          setDeletedItems(new Set());
          setCreatorDisplayName(invToEdit.created_by_email || user.name || '');

          // Fetch the creator's phone from the users table for accurate header phone
          if (invToEdit.created_by) {
            const { data: uData } = await supabase
              .from('users')
              .select('phone, name')
              .eq('username', invToEdit.created_by)
              .maybeSingle();
            if (uData?.phone) {
              setCreatorPhone(uData.phone);
            }
            if (uData?.name) {
              setCreatorDisplayName(uData.name);
            }
          }
        }
      } catch (error) {
        console.warn("Error fetching data in InvoiceGenerator:", error);
      }
    };
    fetchData();
  }, [userRole, user, isAdmin, editId, searchParams, navigate]);

  const handleClientChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const id = e.target.value;
    setSelectedClientId(id);
    if (id === 'custom') {
      setBillTo('');
      setBillToAddress('');
      setBillToPhone('');
    } else {
      const client = clients.find(c => c.id === id);
      if (client) {
        setBillTo(client.name || '');
        setBillToAddress(client.address || '');
        setBillToPhone(client.phone || '');
      }
    }
  };

  const toggleAccount = (id: string) => {
    setSelectedAccounts(prev => 
      prev.includes(id) ? prev.filter(a => a !== id) : [...prev, id]
    );
  };

  const parsedItems = useMemo(() => {
    return rawInput.split('\n').filter(line => line.trim() !== '').map((line, index) => {
      const trimmed = line.trim();
      const priceMatch = trimmed.match(/(?:@|-|at|for)?\s*(?:N|₦|\$|€|£)?\s*([\d,.]+)\s*(?:each)?$/i);
      let price = 0;
      let textWithoutPrice = trimmed;

      if (priceMatch) {
        price = parseFloat(priceMatch[1].replace(/,/g, ''));
        textWithoutPrice = trimmed.slice(0, priceMatch.index).trim();
      }

      let qty = 1;
      const qtyMatch = textWithoutPrice.match(/^(\d+)\s+(.+)/);
      if (qtyMatch) {
        qty = parseInt(qtyMatch[1], 10);
        textWithoutPrice = qtyMatch[2].trim();
      } else {
         const endQtyMatch = textWithoutPrice.match(/(.+)\s+(\d+)$/);
         if (endQtyMatch) {
            qty = parseInt(endQtyMatch[2], 10);
            textWithoutPrice = endQtyMatch[1].trim();
         }
      }

      let description = textWithoutPrice.replace(/^(?:x|-|@|\*|:)\s*/, '').replace(/\s*(?:x|-|@|\*|:)$/, '').trim();
      // Strip out common packaging words
      description = description.replace(/^(?:bags? of|packs? of|bottles? of|botte of|cartons? of|pairs? of|pieces? of|litres? of|gallons? of|boxes? of|tins? of|cans? of|sachets? of|bundles? of|rolls? of)\s+/i, '').trim();
      if (!description) description = 'Item';

      if (price === 0) {
          const numbers = description.match(/[\d,.]+/g);
          if (numbers && numbers.length > 0) {
             price = parseFloat(numbers[numbers.length - 1].replace(/,/g, ''));
             description = description.substring(0, description.lastIndexOf(numbers[numbers.length - 1])).trim();
          }
      }

      return {
        id: `r-${index}`,
        qty,
        description,
        price,
        total: qty * price,
        isManual: false
      };
    });
  }, [rawInput]);

  const handleRemoveItem = (itemId: string) => {
    setManualItems(prev => prev.filter(item => item.id !== itemId));
    setDeletedItems(prev => {
      const next = new Set(prev);
      next.add(itemId);
      return next;
    });
    setItemOverrides(prev => {
      if (!(itemId in prev)) return prev;
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    setSavedDocId(null);
    toast.success('Product removed from invoice');
  };

  const handleUpdateItemQty = (itemId: string, rawVal: string) => {
    const parsed = parseInt(rawVal, 10);
    const nextQty = Number.isNaN(parsed) ? 0 : Math.max(0, parsed);
    setItemOverrides(prev => ({ ...prev, [itemId]: { ...prev[itemId], qty: nextQty } }));
    setSavedDocId(null);
  };

  const allItems = useMemo(() => {
    return [...parsedItems, ...manualItems]
      .filter(item => !deletedItems.has(item.id))
      .map((item, index) => {
        const override = itemOverrides[item.id] || {};
        const qty = override.qty !== undefined ? override.qty : item.qty;
        const price = override.price !== undefined ? override.price : item.price;
        const description = isProductNameLocked
          ? item.description
          : (override.description !== undefined ? override.description : item.description);
        return {
          ...item,
          description,
          qty,
          price,
          total: qty * price,
          displayId: (index + 1).toString().padStart(2, '0')
        };
      });
  }, [parsedItems, manualItems, itemOverrides, deletedItems, isProductNameLocked]);

  const hasBelowWholesalePrice = useMemo(() => {
    const isRep = isSalesRep || user?.role === 'sales_rep';
    if (isRep || user?.role === 'admin') return false;
    for (const item of allItems) {
      const descLower = (item.description || '').toLowerCase();
      const isDispatch = descLower.includes('dispatch') || descLower.includes('delivery') || descLower.includes('logistics');
      if (isDispatch) continue;

      const matchedProduct = products.find(p => (p.name || '').toLowerCase() === descLower);
      if (matchedProduct) {
        const tier = user?.pricingTier || 'bronze';
        let minWp = matchedProduct.wholesalePriceBronze || matchedProduct.wholesalePrice || 0;
        if (tier === 'gold') minWp = matchedProduct.wholesalePriceGold || matchedProduct.wholesalePrice || 0;
        else if (tier === 'silver') minWp = matchedProduct.wholesalePriceSilver || matchedProduct.wholesalePrice || 0;

        if (item.price < minWp) {
          return true;
        }
      }
    }
    return false;
  }, [allItems, products, user, isSalesRep]);

  const subtotal = allItems.reduce((acc, item) => acc + item.total, 0);
  const vatAmount = subtotal * (vatRate / 100);
  const grandTotal = subtotal + vatAmount;

  const formatCurrency = (amount: number) => {
    const symbol = currency === 'NGN' ? '₦' : currency === 'USD' ? '$' : currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : '';
    return `${symbol}${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const formatDate = (dateStr: string) => {
    if (!dateStr) return '';
    return new Date(dateStr).toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });
  };

  const saveInvoiceToDb = async () => {
    if (!user) return false;
    if (savedDocId) return true; // Already saved

    if (!billTo.trim()) {
      toast.error('Please enter or select a Client Name (Bill To).');
      return false;
    }

    if (allItems.length === 0) {
      toast.error('Please add at least one item to the invoice.');
      return false;
    }

    if (allItems.some(item => !item.qty || item.qty <= 0)) {
      toast.error('Please enter a quantity greater than 0 for all items.');
      return false;
    }

    if (isSalesUser) {
      const validProductNames = new Set(products.map(p => (p.name || '').trim().toLowerCase()));
      const invalidItem = allItems.find(item => {
        if (editingInvoiceId && item.isExisting) return false;
        const descLower = (item.description || '').trim().toLowerCase();
        return !validProductNames.has(descLower);
      });
      if (invalidItem) {
        toast.error(`"${invalidItem.description}" is not in the Knowledge Bank. Please select products only from the Knowledge Bank list.`);
        return false;
      }
    }

    const isRep = isSalesRep || user?.role === 'sales_rep';
    if (!isRep && user?.role !== 'admin') {
      for (const item of allItems) {
        const descLower = (item.description || '').toLowerCase();
        const isDispatch = descLower.includes('dispatch') || descLower.includes('delivery') || descLower.includes('logistics');
        if (isDispatch) continue;

        const matchedProduct = products.find(p => (p.name || '').toLowerCase() === descLower);
        if (matchedProduct) {
          const tier = user?.pricingTier || 'bronze';
          let minWp = matchedProduct.wholesalePriceBronze || matchedProduct.wholesalePrice || 0;
          if (tier === 'gold') minWp = matchedProduct.wholesalePriceGold || matchedProduct.wholesalePrice || 0;
          else if (tier === 'silver') minWp = matchedProduct.wholesalePriceSilver || matchedProduct.wholesalePrice || 0;

          if (item.price < minWp) {
            toast.error(`Cannot create invoice! "${item.description}" price (₦${item.price.toLocaleString()}) is below your package minimum wholesale price (₦${minWp.toLocaleString()}).`);
            return false;
          }
        }
      }
    }

    setIsSaving(true);
    try {
      const isRep = isSalesRep || user?.role === 'sales_rep';
      const itemsWithWholesale = allItems.map(item => {
         const descLower = (item.description || '').toLowerCase();
         const isDispatch = descLower.includes('dispatch') || descLower.includes('delivery') || descLower.includes('logistics');
         
         const matchedProduct = products.find(p => (p.name || '').toLowerCase() === descLower);
         let wp = 0;
         if (matchedProduct && !isRep && !isDispatch) {
           const tier = user?.pricingTier || 'bronze';
           if (tier === 'gold') wp = matchedProduct.wholesalePriceGold || matchedProduct.wholesalePrice || 0;
           else if (tier === 'silver') wp = matchedProduct.wholesalePriceSilver || matchedProduct.wholesalePrice || 0;
           else wp = matchedProduct.wholesalePriceBronze || matchedProduct.wholesalePrice || 0;
         }
         return { 
           ...item, 
           isDispatch,
           wholesalePrice: (isRep || isDispatch) ? 0 : wp, 
           wholesaleTotal: (isRep || isDispatch) ? 0 : wp * item.qty, 
           profit: (isRep || isDispatch) ? 0 : (item.price - wp) * item.qty 
         };
      });
      const wholesaleTotal = isRep ? 0 : itemsWithWholesale.reduce((acc, item) => acc + (item.wholesaleTotal || 0), 0);
      const profitTotal = isRep ? 0 : itemsWithWholesale.reduce((acc, item) => acc + (item.profit || 0), 0);

      // Ensure client is automatically added to this user's own saved client list
      let finalClientId = selectedClientId;
      const trimmedClientName = billTo.trim();
      const myUsername = (user?.username || 'admin').toLowerCase().trim();

      try {
        const [{ data: clientMatches }, { data: creatorsSetting }] = await Promise.all([
          supabase
            .from('clients')
            .select('id, name')
            .ilike('name', trimmedClientName),
          supabase
            .from('settings')
            .select('value')
            .eq('key', 'client_creators')
            .maybeSingle()
        ]);

        const latestCreators: Record<string, string> = { ...(creatorsSetting?.value || {}) };
        const selectedClientObj = clients.find(c => c.id === selectedClientId);
        const selectedStillMatchesName =
          selectedClientObj &&
          !selectedClientObj.id.startsWith('client_inv_') &&
          (selectedClientObj.name || '').trim().toLowerCase() === trimmedClientName.toLowerCase();

        // Match only a registered client belonging to this user (or any match for admin)
        const ownedMatch = selectedStillMatchesName
          ? { id: selectedClientObj.id, name: selectedClientObj.name }
          : (clientMatches || []).find((m: any) => {
              const owner = (latestCreators[m.id] || '').toLowerCase().trim();
              return isAdmin ? true : owner === myUsername;
            });

        if (ownedMatch) {
          finalClientId = ownedMatch.id;
          if (billToPhone.trim() || billToAddress.trim()) {
            await supabase.from('clients').update({
              ...(billToPhone.trim() ? { phone: billToPhone.trim() } : {}),
              ...(billToAddress.trim() ? { address: billToAddress.trim() } : {})
            }).eq('id', finalClientId);
          }
          if (!latestCreators[finalClientId]) {
            latestCreators[finalClientId] = myUsername;
            await supabase.from('settings').upsert({
              key: 'client_creators',
              value: latestCreators,
              updated_at: new Date().toISOString()
            });
          }
        } else {
          finalClientId = `client_${Date.now()}`;
          const newClientRow = {
            id: finalClientId,
            name: trimmedClientName,
            address: billToAddress.trim() || '',
            phone: billToPhone.trim() || '',
            email: ''
          };
          await supabase.from('clients').insert(newClientRow);

          latestCreators[finalClientId] = myUsername;
          await supabase.from('settings').upsert({
            key: 'client_creators',
            value: latestCreators,
            updated_at: new Date().toISOString()
          });

          setClients(prev => {
            const withoutSynthetic = prev.filter(
              c => (c.name || '').trim().toLowerCase() !== trimmedClientName.toLowerCase()
            );
            return [...withoutSynthetic, { ...newClientRow, createdBy: myUsername }].sort((a, b) =>
              (a.name || '').localeCompare(b.name || '')
            );
          });
          setSelectedClientId(finalClientId);
        }
      } catch (clientErr) {
        console.warn("Could not auto-register client in Supabase:", clientErr);
      }

      if (editingInvoiceId) {
        // Updating an existing unpaid invoice
        const updatePayload = {
          client_id: finalClientId || 'unknown',
          client_name: billTo.trim(),
          client_address: billToAddress.trim(),
          client_phone: billToPhone.trim(),
          items: itemsWithWholesale,
          subtotal,
          vat_rate: vatRate,
          vat_amount: vatAmount,
          grand_total: grandTotal,
          wholesale_total: wholesaleTotal,
          profit_total: profitTotal,
          currency,
          issue_date: issueDate,
          due_date: dueDate,
        };

        const { error: updErr } = await supabase
          .from('invoices')
          .update(updatePayload)
          .eq('id', editingInvoiceId);

        if (updErr) throw updErr;

        if (user?.username) {
          localStorage.removeItem(`gcis_invoice_draft_${user.username}`);
        }
        setSavedDocId(editingInvoiceId);
        return true;
      }

      const invoiceId = `inv_${Date.now()}`;
      const supaInvoiceData = {
        id: invoiceId,
        invoice_number: invoiceNumber,
        client_id: finalClientId || 'unknown',
        client_name: billTo.trim(),
        client_address: billToAddress.trim(),
        client_phone: billToPhone.trim(),
        items: itemsWithWholesale,
        subtotal,
        vat_rate: vatRate,
        vat_amount: vatAmount,
        grand_total: grandTotal,
        wholesale_total: wholesaleTotal,
        profit_total: profitTotal,
        currency,
        issue_date: issueDate,
        due_date: dueDate,
        status: 'unpaid',
        profit_status: isRep ? 'salaried_staff' : 'unpaid',
        created_by: user?.username || 'Unknown',
        created_by_email: user?.name || 'Unknown',
        proof_of_payment: ''
      };
      
      const { error: insErr } = await supabase.from('invoices').insert(supaInvoiceData);
      if (insErr) throw insErr;

      if (user?.username) {
        localStorage.removeItem(`gcis_invoice_draft_${user.username}`);
      }
      setSavedDocId(invoiceId);
      return true;
    } catch (error: any) {
       toast.error((editingInvoiceId ? 'Failed to update invoice: ' : 'Failed to create invoice: ') + (error.message || error));
       return false;
    } finally {
      setIsSaving(false);
    }
  };

  const handlePrint = async () => {
    const success = await saveInvoiceToDb();
    if (success) {
      setShowPrintModal(true);
    }
  };

  const handleSave = async () => {
    const success = await saveInvoiceToDb();
    if (success) {
      if (user?.username) {
        localStorage.removeItem(`gcis_invoice_draft_${user.username}`);
      }
      toast.success(editingInvoiceId ? 'Invoice updated successfully' : 'Invoice saved successfully');
      navigate(editingInvoiceId ? `/invoice/${editingInvoiceId}` : '/invoices');
    }
  };

  return (
      <div className='flex-1 flex flex-col lg:flex-row gap-6 p-4 lg:p-6 overflow-y-auto lg:overflow-hidden print:p-0 print:overflow-visible print:block print:block print:overflow-visible'>
        <section className='w-full lg:w-[400px] flex flex-col gap-5 lg:overflow-y-auto pr-0 lg:pr-2 print:hidden shrink-0'>
          {/* Banner for Edit Mode */}
          {editingInvoiceId && (
            <div className="bg-amber-50 border-2 border-amber-300 rounded-lg p-3.5 flex items-start justify-between gap-3 shadow-xs">
              <div className="flex items-start gap-2.5">
                <Edit3 className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-xs font-bold text-amber-950 uppercase tracking-wide">
                    Editing Unpaid Invoice: {invoiceNumber}
                  </h3>
                  <p className="text-xs text-amber-800 mt-0.5 leading-relaxed">
                    {isProductNameLocked
                      ? 'You can update item quantities, delete existing products, or add products from the Knowledge Bank. Product names are locked.'
                      : 'You can update details, items, or shipping. Changes will update the existing invoice.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => navigate('/invoices')}
                className="text-xs font-bold text-amber-800 hover:text-amber-950 bg-amber-100 hover:bg-amber-200 px-2.5 py-1 rounded transition-colors whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
            </div>
          )}

          {/* Invoice Items Manager (mobile & desktop friendly, prominent when editing or when items exist) */}
          {allItems.length > 0 && (
            <div className='bg-white p-4 sm:p-5 rounded-md border border-gray-200 shadow-sm shrink-0'>
              <div className="flex items-center justify-between gap-2 mb-3">
                <h2 className='text-sm font-semibold uppercase tracking-wider text-gray-600'>
                  {editingInvoiceId ? `Existing Invoice Items (${allItems.length})` : `Added Items (${allItems.length})`}
                </h2>
                {isProductNameLocked && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                    <Lock className="w-2.5 h-2.5" />
                    Names Locked
                  </span>
                )}
              </div>
              <div className="space-y-2.5 max-h-72 overflow-y-auto pr-0.5">
                {allItems.map((item) => (
                  <div
                    key={item.id}
                    className="p-3 rounded-md border border-gray-200 bg-gray-50/70 flex flex-col gap-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-mono font-bold text-gray-400">#{item.displayId}</span>
                          {isProductNameLocked ? (
                            <p className="text-sm font-semibold text-gray-900 break-words flex items-center gap-1.5">
                              <span>{item.description}</span>
                              <Lock className="w-3 h-3 text-gray-400 shrink-0" aria-label="Product name locked" />
                            </p>
                          ) : (
                            <input
                              type="text"
                              value={item.description}
                              onChange={(e) => {
                                setItemOverrides(prev => ({ ...prev, [item.id]: { ...prev[item.id], description: e.target.value } }));
                                setSavedDocId(null);
                              }}
                              className="w-full text-sm font-semibold text-gray-900 bg-white border border-gray-200 rounded px-2 py-1 outline-none focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]"
                            />
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveItem(item.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 active:bg-red-200 border border-red-200 rounded-md transition-colors shrink-0"
                        title="Delete product from invoice"
                        aria-label={`Delete ${item.description}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-3 pt-1 border-t border-gray-200/70">
                      <div className="flex items-center gap-2">
                        <label className="text-[11px] font-bold text-gray-500 uppercase">Qty:</label>
                        <input
                          type="number"
                          min="0"
                          value={item.qty}
                          onChange={(e) => handleUpdateItemQty(item.id, e.target.value)}
                          className="w-20 px-2 py-1 text-sm font-semibold text-center bg-white border border-gray-300 rounded outline-none focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]"
                          aria-label={`Quantity for ${item.description}`}
                        />
                      </div>
                      <div className="text-right">
                        <p className="text-[11px] text-gray-500">Unit: {formatCurrency(item.price)}</p>
                        <p className="text-xs font-bold text-[#0F5132]">Total: {formatCurrency(item.total)}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Banner for Restored Draft */}
          {hasRestoredDraft && !editingInvoiceId && (
            <div className="bg-emerald-50 border border-emerald-300 rounded-lg p-3 flex items-start justify-between gap-3 shadow-2xs">
              <div className="flex items-start gap-2">
                <RotateCcw className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-xs font-bold text-emerald-950">
                    Draft Restored {draftSavedAt ? `(${draftSavedAt})` : ''}
                  </h3>
                  <p className="text-[11px] text-emerald-800 mt-0.5">
                    Your unsaved invoice was auto-recovered. You can continue or discard.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDiscardDraft}
                className="text-[11px] font-bold text-red-700 hover:text-red-900 bg-white hover:bg-red-50 border border-red-200 px-2.5 py-1 rounded transition-colors whitespace-nowrap shrink-0"
                title="Discard draft and start fresh"
              >
                Discard Draft
              </button>
            </div>
          )}

          <div className='bg-white p-5 rounded-md border border-gray-200 shadow-sm shrink-0'>
            <h2 className='text-sm font-semibold mb-3 uppercase tracking-wider text-gray-500'>1. Add Items</h2>
            <div className='grid grid-cols-12 gap-2 mb-3'>
              <div className='col-span-12 relative'>
                <label className='block text-[10px] font-bold text-gray-500 uppercase mb-1'>
                  {isSalesUser ? 'Select Product from Knowledge Bank *' : 'Select from Price List (Optional)'}
                </label>
                <input
                  type="text"
                  placeholder="Search and select a product from the list..."
                  className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754] mb-2'
                  value={productSearch}
                  onFocus={() => setShowProductDropdown(true)}
                  onChange={(e) => {
                    setProductSearch(e.target.value);
                    setShowProductDropdown(true);
                  }}
                  onBlur={() => setTimeout(() => setShowProductDropdown(false), 200)}
                />
                {showProductDropdown && (
                  <div className="absolute z-20 w-full bg-white border border-gray-300 rounded-md shadow-lg max-h-56 overflow-auto mt-[-8px]">
                    {products.filter(p => p.name.toLowerCase().includes(productSearch.toLowerCase())).map(p => {
                      const sym = currency === 'NGN' ? '₦' : currency === 'USD' ? '$' : currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : '';
                      const isAvailable = p.available !== false;
                      return (
                      <div 
                        key={p.id} 
                        className={`p-2.5 text-sm border-b border-gray-100 last:border-0 transition-colors ${
                          isAvailable 
                            ? 'hover:bg-emerald-50/50 cursor-pointer' 
                            : 'bg-amber-50/40 cursor-not-allowed opacity-80'
                        }`}
                        onMouseDown={(e) => {
                          // Use onMouseDown so it fires before onBlur
                          e.preventDefault();
                          if (!isAvailable) {
                            toast.error(`"${p.name}" is currently Out of Stock / Unavailable!`, {
                              icon: '⚠️',
                              duration: 4000
                            });
                            return;
                          }
                          setSelectedProductId(p.id);
                          setManualDesc(p.name);
                          setManualPrice(p.price.toString());
                          setProductSearch('');
                          setShowProductDropdown(false);
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`font-medium ${isAvailable ? 'text-gray-800' : 'text-gray-500 line-through'}`}>{p.name}</span>
                          {!isAvailable ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-full shrink-0">
                              <AlertCircle className="w-3 h-3" />
                              Out of Stock
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full shrink-0">
                              In Stock
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-gray-500 mt-1 flex items-center justify-between">
                          <span>Unit: {sym}{Number(p.price).toLocaleString()}</span>
                          <span>
                          {(() => {
                            const tier = user?.pricingTier || 'bronze';
                            const wp = tier === 'gold' ? (p.wholesalePriceGold || p.wholesalePrice) :
                                       tier === 'silver' ? (p.wholesalePriceSilver || p.wholesalePrice) :
                                       (p.wholesalePriceBronze || p.wholesalePrice);
                            return wp ? `Wholesale: ${sym}${Number(wp).toLocaleString()}` : '';
                          })()}
                          </span>
                        </div>
                      </div>
                    )})}
                    {products.filter(p => p.name.toLowerCase().includes(productSearch.toLowerCase())).length === 0 && (
                      <div className="p-3 text-sm text-gray-500 text-center">No matching products in Knowledge Bank</div>
                    )}
                  </div>
                )}
              </div>
              <div className='col-span-12'>
                <label className='block text-[10px] font-bold text-gray-500 uppercase mb-1'>
                  {isSalesUser ? 'Selected Product (From Knowledge Bank)' : 'Item Name / Description'}
                </label>
                {isSalesUser ? (
                  manualDesc && selectedProductId ? (
                    <div className="w-full p-2 text-sm border border-emerald-300 bg-emerald-50/60 text-emerald-950 rounded-md flex items-center justify-between gap-2">
                      <span className="font-semibold flex items-center gap-1.5 min-w-0 break-words">
                        <Lock className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        <span>{manualDesc}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedProductId(null);
                          setManualDesc('');
                          setManualPrice('');
                          setManualQty(0);
                        }}
                        className="text-gray-500 hover:text-red-600 p-0.5 rounded shrink-0"
                        title="Clear selected product"
                        aria-label="Clear selected product"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="w-full p-2 text-xs text-gray-500 bg-gray-50 border border-dashed border-gray-300 rounded-md">
                      Select a product from the Knowledge Bank list above to add it to this invoice.
                    </div>
                  )
                ) : (
                  <input
                    type='text'
                    className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]'
                    value={manualDesc}
                    onChange={(e) => {
                      setManualDesc(e.target.value);
                      setSelectedProductId(null);
                    }}
                    placeholder='e.g. Fertilizer'
                  />
                )}
              </div>
              <div className='col-span-4'>
                <label className='block text-[10px] font-bold text-gray-500 uppercase mb-1'>Qty</label>
                <input
                  type='number'
                  min="0"
                  className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]'
                  value={manualQty}
                  onChange={(e) => {
                    const parsed = parseInt(e.target.value, 10);
                    setManualQty(Number.isNaN(parsed) ? 0 : Math.max(0, parsed));
                  }}
                />
              </div>
              <div className='col-span-8'>
                <label className='block text-[10px] font-bold text-gray-500 uppercase mb-1'>Unit Price</label>
                <input type='number' min="0" className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]' value={manualPrice} onChange={(e) => setManualPrice(e.target.value)} placeholder='0.00' />
              </div>
            </div>
            <button 
              type="button"
              onClick={() => {
                if (isSalesUser) {
                  const matchedProd = products.find(
                    p => (selectedProductId && p.id === selectedProductId) || (p.name || '').trim().toLowerCase() === manualDesc.trim().toLowerCase()
                  );
                  if (!matchedProd) {
                    toast.error('Please select a valid product from the Knowledge Bank list.');
                    return;
                  }
                  if (matchedProd.available === false) {
                    toast.error(`"${matchedProd.name}" is currently Out of Stock / Unavailable!`);
                    return;
                  }
                }
                if (!manualDesc.trim()) return;
                if (!manualQty || manualQty <= 0) {
                  toast.error('Please enter a quantity greater than 0.');
                  return;
                }
                const qty = manualQty;
                const price = parseFloat(manualPrice) || 0;
                const canonicalName = isSalesUser
                  ? (products.find(p => p.id === selectedProductId)?.name || manualDesc.trim())
                  : manualDesc.trim();
                setManualItems([...manualItems, { id: `m-${Date.now()}`, productId: selectedProductId || undefined, qty: qty, description: canonicalName, price: price, total: qty * price, isManual: true }]);
                setSavedDocId(null);
                setSelectedProductId(null);
                setManualDesc('');
                setManualQty(0);
                setManualPrice('');
              }}
              disabled={isSalesUser ? (!selectedProductId || !manualDesc.trim()) : !manualDesc.trim()}
              className='w-full bg-gray-100 text-gray-700 px-4 py-2 rounded-md font-bold text-sm flex items-center justify-center hover:bg-gray-200 transition-colors disabled:opacity-50 disabled:cursor-not-allowed'
            >
              Add Item
            </button>
          </div>
          
          <div className='bg-white p-5 rounded-md border border-gray-200 shadow-sm shrink-0'>
            <h2 className='text-sm font-semibold mb-3 uppercase tracking-wider text-gray-500'>2. Invoice Details</h2>
            <div className='grid grid-cols-2 gap-4'>
              <div className='col-span-2'>
                <label className='block text-[11px] font-bold text-gray-600 uppercase mb-1'>Select Client</label>
                <select className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]' value={selectedClientId} onChange={handleClientChange}>
                  <option value="" disabled>-- Select a Client --</option>
                  <option value="custom">Custom / New Client</option>
                  {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div className='col-span-2'>
                <label className='block text-[11px] font-bold text-gray-600 uppercase mb-1'>Bill To (Name)</label>
                <input type='text' className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]' value={billTo} onChange={(e) => setBillTo(e.target.value)} />
              </div>
              <div className='col-span-2'>
                <label className='block text-[11px] font-bold text-gray-600 uppercase mb-1'>Ship to (Address)</label>
                <textarea className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754] resize-none h-16' value={billToAddress} onChange={(e) => setBillToAddress(e.target.value)} placeholder="Client shipping or delivery address..." />
              </div>
              <div className='col-span-2'>
                <label className='block text-[11px] font-bold text-gray-600 uppercase mb-1'>Client Phone Number</label>
                <input type='tel' className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]' value={billToPhone} onChange={(e) => setBillToPhone(e.target.value)} placeholder="e.g. 08012345678" />
              </div>
              <div>
                <label className='block text-[11px] font-bold text-gray-600 uppercase mb-1'>Invoice #</label>
                <input type='text' className='w-full p-2 text-sm border border-gray-300 rounded-md font-mono outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]' value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
              </div>
              <div>
                <label className='block text-[11px] font-bold text-gray-600 uppercase mb-1'>Currency</label>
                <select className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]' value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  <option value="NGN">NGN (₦) - Naira</option>
                  <option value="USD">USD ($) - Dollar</option>
                  <option value="EUR">EUR (€) - Euro</option>
                  <option value="GBP">GBP (£) - Pound</option>
                </select>
              </div>
              <div>
                <label className='block text-[11px] font-bold text-gray-600 uppercase mb-1'>Issue Date</label>
                <input type='date' className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]' value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
              </div>
              <div>
                <label className='block text-[11px] font-bold text-gray-600 uppercase mb-1'>Due Date</label>
                <input type='date' className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]' value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              </div>
              <div className='col-span-2'>
                <label className='block text-[11px] font-bold text-gray-600 uppercase mb-1'>VAT Rate (%)</label>
                <input type='number' min="0" max="100" step="0.1" className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754]' value={vatRate} onChange={(e) => setVatRate(parseFloat(e.target.value) || 0)} />
              </div>
              <div className='col-span-2'>
                {isStaticRole && !isAdmin ? (
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <label className='block text-[11px] font-bold text-gray-700 uppercase'>Payment Accounts (Static Policy)</label>
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300">
                        <Lock className="w-2.5 h-2.5" />
                        {userRole === 'sales_rep' ? 'Sales Rep Fixed' : 'Sales Agent Fixed'}
                      </span>
                    </div>

                    <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-3 space-y-2.5 mb-4">
                      <p className="text-xs text-emerald-950 font-medium leading-relaxed">
                        As a {userRole === 'sales_rep' ? 'Sales Representative' : 'Sales Agent'}, payment details are <strong>static and locked</strong> by company policy. The following accounts are automatically added to all your invoices by default:
                      </p>

                      <div className="grid grid-cols-1 gap-2">
                        {activePaymentAccounts.map((acc: any) => (
                          <div key={acc.id || acc.accountNumber} className="bg-white p-2.5 rounded border border-emerald-200 shadow-2xs">
                            <div className="flex items-center justify-between">
                              <p className="font-bold text-xs text-[#0F5132] flex items-center gap-1">
                                <Building2 className="w-3.5 h-3.5" />
                                {acc.bankName}
                              </p>
                              <span className="text-[10px] bg-emerald-50 text-emerald-700 font-mono font-bold px-1.5 py-0.5 rounded border border-emerald-200">
                                {acc.accountNumber.slice(-3) === '419' ? '...419' : acc.accountNumber.slice(-3) === '517' ? '...517' : 'Default'}
                              </span>
                            </div>
                            <p className="text-gray-900 font-mono text-xs font-bold mt-1 tracking-wider">{acc.accountNumber}</p>
                            <p className="text-gray-500 text-[10px] truncate mt-0.5">{acc.accountName}</p>
                          </div>
                        ))}
                      </div>

                      <div className="text-[11px] text-emerald-800 flex items-center gap-1.5 pt-1 border-t border-emerald-200/60 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span>
                          {userRole === 'sales_rep'
                            ? 'Default: Moniepoint (ending in 419) & First Monie.'
                            : 'Default: Moniepoint (ending in 517) & Stanbic IBTC Bank.'}
                        </span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <label className='block text-[11px] font-bold text-gray-700 uppercase'>Payment Accounts</label>
                      <span className="text-[10px] font-bold text-gray-500 bg-gray-100 px-2 py-0.5 rounded">Admin Custom</span>
                    </div>

                    <div className="flex flex-wrap gap-1.5 mb-2.5">
                      <button
                        type="button"
                        onClick={() => loadPresetAccounts('sales_rep')}
                        className="text-[11px] font-semibold px-2 py-1 bg-gray-100 hover:bg-emerald-50 text-gray-700 hover:text-emerald-800 border border-gray-200 rounded transition-colors"
                      >
                        Rep Preset (419 & First Monie)
                      </button>
                      <button
                        type="button"
                        onClick={() => loadPresetAccounts('sales_agent')}
                        className="text-[11px] font-semibold px-2 py-1 bg-gray-100 hover:bg-emerald-50 text-gray-700 hover:text-emerald-800 border border-gray-200 rounded transition-colors"
                      >
                        Agent Preset (517 & Stanbic)
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedAccounts(companySettings?.paymentAccounts?.map((a: any) => a.id) || [])}
                        className="text-[11px] font-semibold px-2 py-1 bg-gray-100 hover:bg-gray-200 text-gray-600 border border-gray-200 rounded transition-colors"
                      >
                        Select All
                      </button>
                    </div>

                    <div className="space-y-2 mb-4">
                      {companySettings?.paymentAccounts?.map((acc: any) => (
                        <label key={acc.id} className="flex items-center gap-2 text-sm cursor-pointer hover:bg-gray-50 p-2 border border-gray-100 rounded">
                          <input 
                            type="checkbox" 
                            checked={selectedAccounts.includes(acc.id)}
                            onChange={() => toggleAccount(acc.id)}
                            className="rounded text-[#0F5132] focus:ring-[#0F5132]"
                          />
                          <span className="font-medium">{acc.bankName}</span>
                          <span className="text-gray-500 font-mono text-xs">- {acc.accountNumber}</span>
                        </label>
                      ))}
                      {(!companySettings?.paymentAccounts || companySettings.paymentAccounts.length === 0) && (
                        <p className="text-xs text-gray-500">No payment accounts found in Settings.</p>
                      )}
                    </div>
                  </div>
                )}

                <label className='block text-[11px] font-bold text-gray-600 uppercase mb-1'>Additional Notes</label>
                <textarea className='w-full p-2 text-sm border border-gray-300 rounded-md outline-none focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754] resize-none h-20' value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Enter any additional notes..." />
              </div>
            </div>
            
            {hasBelowWholesalePrice && (
              <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800 font-bold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                <span>Cannot create or save invoice. One or more items are priced below your package minimum wholesale price. Please update the price(s) to continue.</span>
              </div>
            )}
            
            <button 
              onClick={handleSave} 
              disabled={isSaving || allItems.length === 0 || hasBelowWholesalePrice}
              className='mt-4 w-full bg-[#0F5132] text-white px-6 py-3 rounded-md font-bold text-sm flex items-center justify-center gap-2 hover:bg-[#198754] transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed'
            >
              <Save className='h-4 w-4' />
              {isSaving 
                ? (editingInvoiceId ? 'Updating Invoice...' : 'Saving...') 
                : hasBelowWholesalePrice 
                ? 'Price Below Wholesale Limit' 
                : editingInvoiceId 
                ? 'Update Invoice' 
                : 'Save Invoice'}
            </button>
            {draftSavedAt && !editingInvoiceId && (
              <div className="flex items-center justify-center gap-1.5 text-[11px] text-emerald-700 font-medium mt-2">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                <span>Auto-saved draft at {draftSavedAt}</span>
              </div>
            )}
          </div>
        </section>

        <section className='flex-1 bg-[#F8F9FA] rounded-md border border-gray-200 shadow-inner overflow-hidden flex flex-col print:border-none print:shadow-none print:rounded-none print:overflow-visible print:bg-white min-h-[500px] lg:min-h-0'>
          <div className='flex-1 overflow-x-auto overflow-y-auto p-4 flex justify-start lg:justify-center print:p-0 print:overflow-visible print:block'>
            {showPrintModal ? null : (
<div id="invoice-preview" className='@container bg-white w-full max-w-[800px] mx-auto shrink-0 p-4 @2xl:p-10 shadow-sm border border-gray-200 relative print:shadow-none print:border-none print:p-0 print:overflow-visible print:block print:w-full print:min-w-0 print:max-w-none'>
            {/* Center UNPAID Stamp */}
            <div className='absolute inset-0 flex items-center justify-center pointer-events-none z-10 overflow-hidden'>
              <div className='rotate-[-30deg] opacity-[0.15] border-[6px] border-red-500 text-red-500 px-8 py-4 font-black text-6xl @2xl:text-8xl uppercase tracking-widest rounded-xl'>UNPAID</div>
            </div>
            
            <div className='flex flex-col @2xl:flex-row justify-between items-start mb-6 @2xl:mb-10 gap-6 @2xl:gap-0'>
              <div className='flex items-center gap-5'>
                <div className='w-32 sm:w-40 h-24 sm:h-32 flex items-center justify-center shrink-0 overflow-hidden'>
                  <img 
                    src={companySettings?.logoUrl || "https://res.cloudinary.com/duwpkzkg1/image/upload/Green_Collar_qf1snd.png"}
                    alt={companySettings?.name || "Logo"}
                    className="w-full h-full object-contain" 
                    referrerPolicy="no-referrer" crossOrigin="anonymous" 
                    onError={(e) => { 
                      e.currentTarget.src = 'https://picsum.photos/seed/gcis_logo/150/150'; 
                    }} 
                  />
                </div>
                <div>
                  <h3 className='text-3xl font-black text-[#0F5132] tracking-wider'>INVOICE</h3>
                  <p className='text-gray-500 text-[13px] font-mono uppercase mt-1'>Invoice #: {invoiceNumber}</p>
                  <p className='text-gray-500 text-[13px] font-mono uppercase mt-0.5'>Issued By: {creatorDisplayName || user?.name}</p>
                </div>
              </div>
              <div className='text-left @2xl:text-right'>
                <h4 className='font-bold text-lg text-[#212529]'>{companySettings?.name || 'Green Collar Integrated Services'}</h4>
                <p className='text-sm text-gray-500 whitespace-pre-wrap'>{companySettings?.address || '12 Industrial Way, Ikeja\nLagos, Nigeria'}</p>
                {companySettings?.email && <p className='text-sm text-[#0F5132] font-medium mt-1'>{companySettings.email}</p>}
                {(creatorPhone || user?.phone || companySettings?.phone) && (
                  <p className='text-sm text-gray-500 mt-1'>{creatorPhone || user?.phone || companySettings?.phone}</p>
                )}
              </div>
            </div>
            
            <div className='grid grid-cols-2 gap-8 mb-10'>
              <div className='p-5 bg-[#F8F9FA] rounded-md border-l-4 border-[#0F5132] print:border-[#0F5132] print:bg-gray-50'>
                <h5 className='text-xs font-bold text-gray-400 uppercase mb-2 tracking-wider'>Shipped To:</h5>
                <p className='font-bold text-base text-[#212529]'>{billTo || 'Client Name'}</p>
                {billToAddress && <p className='text-sm text-gray-600 whitespace-pre-wrap mt-1'>{billToAddress}</p>}
                {billToPhone && <p className='text-sm text-[#0F5132] font-medium mt-1'>Tel: {billToPhone}</p>}
              </div>
              <div className='flex justify-start @2xl:justify-end gap-6 @2xl:gap-12 items-center w-full @2xl:w-auto'>
                <div className='text-left @2xl:text-right'>
                  <h5 className='text-xs font-bold text-gray-400 uppercase mb-2 tracking-wider'>Issue Date:</h5>
                  <p className='text-sm font-semibold text-[#212529]'>{formatDate(issueDate) || '-'}</p>
                </div>
                <div className='text-left @2xl:text-right'>
                  <h5 className='text-xs font-bold text-gray-400 uppercase mb-2 tracking-wider'>Due Date:</h5>
                  <p className='text-sm font-semibold text-[#212529]'>{formatDate(dueDate) || '-'}</p>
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
                  {!isPrinting && (
                    <th className='py-4 text-xs font-bold text-gray-500 uppercase text-center w-12 min-w-[3rem] print:hidden'>Action</th>
                  )}
                </tr>
              </thead>
              <tbody className='divide-y divide-gray-100'>
                {allItems.length > 0 ? allItems.map((item) => (
                  <tr key={item.id} className="group hover:bg-gray-50 transition-colors">
                    <td className='py-4 text-gray-500 font-mono text-xs'>
                      {item.displayId}
                    </td>
                    <td className='py-4 font-medium text-[#212529]'>
                      {isPrinting || isProductNameLocked ? (
                        <div className="w-full p-1 -ml-1 text-[#212529] font-medium flex items-center gap-1.5">
                          <span>{item.description}</span>
                          {!isPrinting && isProductNameLocked && (
                            <span title="Product name cannot be edited" className="inline-flex shrink-0 print:hidden">
                              <Lock className="w-3 h-3 text-gray-400" />
                            </span>
                          )}
                        </div>
                      ) : (
                        <input 
                          type="text"
                          value={item.description}
                          onChange={(e) => {
                            setItemOverrides(prev => ({ ...prev, [item.id]: { ...prev[item.id], description: e.target.value } }));
                            setSavedDocId(null);
                          }}
                          className="w-full bg-transparent border border-transparent hover:border-gray-200 focus:border-transparent p-1 -ml-1 focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754] focus:bg-white rounded outline-none text-[#212529] font-medium transition-all print:p-0 print:overflow-visible print:block print:m-0 print:border-none"
                        />
                      )}
                    </td>
                    <td className='py-4 text-center font-medium'>
                      {isPrinting ? (
                        <div className="w-16 mx-auto p-1 text-center font-medium">{item.qty}</div>
                      ) : (
                        <input 
                          type="number"
                          min="0"
                          value={item.qty}
                          onChange={(e) => handleUpdateItemQty(item.id, e.target.value)}
                          className="w-16 bg-transparent border border-gray-200 hover:border-gray-300 focus:border-transparent p-1 focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754] focus:bg-white rounded outline-none text-center font-medium transition-all print:p-0 print:overflow-visible print:block print:m-0 print:border-none"
                        />
                      )}
                    </td>
                    <td className='py-4 text-right text-gray-600'>
                      <div className="flex flex-col items-end">
                        <div className="flex items-center justify-end">
                          <span>{currency === 'NGN' ? '₦' : currency === 'USD' ? '$' : currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : ''}</span>
                          {isPrinting ? (
                            <div className="w-24 text-right p-1 ml-1 text-gray-600">{item.price}</div>
                          ) : (
                            <input 
                              type="number"
                              min="0"
                              value={item.price}
                              onChange={(e) => {
                                setItemOverrides(prev => ({ ...prev, [item.id]: { ...prev[item.id], price: parseFloat(e.target.value) || 0 } }));
                                setSavedDocId(null);
                              }}
                              className={`w-24 text-right bg-transparent border rounded p-1 outline-none transition-all ml-1 font-medium ${
                                (() => {
                                  if (isSalesRep || user?.role === 'sales_rep') return 'border-transparent hover:border-gray-200 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754] focus:bg-white text-gray-600';
                                  const descLower = (item.description || '').toLowerCase();
                                  const isDispatch = descLower.includes('dispatch') || descLower.includes('delivery') || descLower.includes('logistics');
                                  if (isDispatch) return 'border-transparent hover:border-gray-200 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754] focus:bg-white text-gray-600';
                                  const matched = products.find(p => (p.name || '').toLowerCase() === descLower);
                                  if (!matched) return 'border-transparent hover:border-gray-200 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754] focus:bg-white text-gray-600';
                                  const tier = user?.pricingTier || 'bronze';
                                  let minWp = matched.wholesalePriceBronze || matched.wholesalePrice || 0;
                                  if (tier === 'gold') minWp = matched.wholesalePriceGold || matched.wholesalePrice || 0;
                                  else if (tier === 'silver') minWp = matched.wholesalePriceSilver || matched.wholesalePrice || 0;
                                  return item.price < minWp ? 'border-amber-400 bg-amber-50 text-amber-900 focus:border-amber-600' : 'border-transparent hover:border-gray-200 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754] focus:bg-white text-gray-600';
                                })()
                              }`}
                            />
                          )}
                        </div>
                        {!isPrinting && !isSalesRep && user?.role !== 'sales_rep' && (() => {
                          const descLower = (item.description || '').toLowerCase();
                          const isDispatch = descLower.includes('dispatch') || descLower.includes('delivery') || descLower.includes('logistics');
                          if (isDispatch) return null;
                          const matched = products.find(p => (p.name || '').toLowerCase() === descLower);
                          if (!matched) return null;
                          const tier = user?.pricingTier || 'bronze';
                          let minWp = matched.wholesalePriceBronze || matched.wholesalePrice || 0;
                          if (tier === 'gold') minWp = matched.wholesalePriceGold || matched.wholesalePrice || 0;
                          else if (tier === 'silver') minWp = matched.wholesalePriceSilver || matched.wholesalePrice || 0;
                          if (item.price < minWp) {
                            return (
                              <span className="text-[10px] text-amber-800 font-bold mt-1 text-right max-w-[160px] leading-tight print:hidden">
                                ⚠️ Price is below the recommended selling price (₦{minWp.toLocaleString()})
                              </span>
                            );
                          }
                          return null;
                        })()}
                      </div>
                    </td>
                    <td className='py-4 text-right font-bold text-[#212529]'>{formatCurrency(item.total)}</td>
                    {!isPrinting && (
                      <td className='py-4 text-center print:hidden'>
                        <button
                          type="button"
                          onClick={() => handleRemoveItem(item.id)}
                          className="inline-flex items-center justify-center p-1.5 rounded-md text-red-600 bg-red-50 hover:bg-red-100 active:bg-red-200 border border-red-200 transition-colors"
                          title="Delete product"
                          aria-label={`Delete ${item.description}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    )}
                  </tr>
                )) : (
                  <tr>
                    <td colSpan={isPrinting ? 5 : 6} className="py-8 text-center text-gray-400 italic">No items added. Add items using the form to see them here.</td>
                  </tr>
                )}
              </tbody>
            </table></div>

            <div className='flex flex-col @2xl:flex-row justify-between items-start pt-6 mt-4 gap-8 @2xl:gap-0'>
              <div className='w-full @2xl:w-1/2 @2xl:pr-8'>
                {(activePaymentAccounts.length > 0 || notes) && (
                  <>
                    <h5 className='text-xs font-bold text-gray-400 uppercase mb-3 tracking-wider'>Payment Info & Notes</h5>
                    {activePaymentAccounts.length > 0 && (
                      <div className="space-y-2 mb-4">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {activePaymentAccounts.map((acc: any) => (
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
                    {notes && <p className='text-sm text-gray-600 whitespace-pre-wrap leading-relaxed'>{notes}</p>}
                  </>
                )}
                <div className="mt-6 pt-4 border-t border-gray-100 text-xs text-gray-500 italic">Please note: All payments are non-refundable once the order has been confirmed.</div>
              </div>
              <div className='w-full @2xl:w-72 space-y-3 shrink-0'>
                <div className='flex justify-between text-sm'>
                  <span className='text-gray-500'>Subtotal</span>
                  <span className='font-semibold'>{formatCurrency(subtotal)}</span>
                </div>
                {vatRate > 0 && (
                  <div className='flex justify-between text-sm'>
                    <span className='text-gray-500'>VAT ({vatRate}%)</span>
                    <span className='font-semibold'>{formatCurrency(vatAmount)}</span>
                  </div>
                )}
                <div className='flex justify-between text-xl pt-4 border-t-2 border-gray-200'>
                  <span className='font-black text-[#0F5132]'>Grand Total</span>
                  <span className='font-black text-[#0F5132]'>{formatCurrency(grandTotal)}</span>
                </div>
              </div>
            </div>
          </div>
)}
          </div>
          
          <div className='bg-[#d1fae5] p-4 flex justify-between items-center border-t border-[#0F5132]/20 print:hidden shrink-0'>
            <div className='flex items-center gap-2 text-[#0F5132]'>
              <CheckCircle2 className='h-4 w-4' />
              <span className='text-xs font-semibold uppercase tracking-wider'>Print-ready high resolution preview</span>
            </div>
            <button onClick={handlePrint} className='bg-[#0F5132] text-white px-6 py-2.5 rounded-md font-bold text-sm flex items-center gap-2 hover:bg-[#198754] transition-colors shadow-sm'>
              <Printer className='h-4 w-4' />
              Print / Save PDF
            </button>
          </div>
        </section>
      
      <PrintModal 
        isOpen={showPrintModal} 
        onClose={() => setShowPrintModal(false)}
        isGenerating={isGeneratingPdf}
        onDownloadPdf={async () => {
          setIsGeneratingPdf(true);
          await downloadAsPDF('invoice-preview', `Invoice_${invoiceNumber}.pdf`);
          setIsGeneratingPdf(false);
        }}
      >
        <div id="invoice-preview" className='@container bg-white w-full max-w-[800px] mx-auto shrink-0 p-4 @2xl:p-10 shadow-sm border border-gray-200 relative print:shadow-none print:border-none print:p-0 print:overflow-visible print:block print:w-full print:min-w-0 print:max-w-none'>
            {/* Center UNPAID Stamp */}
            <div className='absolute inset-0 flex items-center justify-center pointer-events-none z-10 overflow-hidden'>
              <div className='rotate-[-30deg] opacity-[0.15] border-[6px] border-red-500 text-red-500 px-8 py-4 font-black text-6xl @2xl:text-8xl uppercase tracking-widest rounded-xl'>UNPAID</div>
            </div>
            
            <div className='flex flex-col @2xl:flex-row justify-between items-start mb-6 @2xl:mb-10 gap-6 @2xl:gap-0'>
              <div className='flex items-center gap-5'>
                <div className='w-32 sm:w-40 h-24 sm:h-32 flex items-center justify-center shrink-0 overflow-hidden'>
                  <img 
                    src={companySettings?.logoUrl || "https://res.cloudinary.com/duwpkzkg1/image/upload/Green_Collar_qf1snd.png"}
                    alt={companySettings?.name || "Logo"}
                    className="w-full h-full object-contain" 
                    referrerPolicy="no-referrer" crossOrigin="anonymous" 
                    onError={(e) => { 
                      e.currentTarget.src = 'https://picsum.photos/seed/gcis_logo/150/150'; 
                    }} 
                  />
                </div>
                <div>
                  <h3 className='text-3xl font-black text-[#0F5132] tracking-wider'>INVOICE</h3>
                  <p className='text-gray-500 text-[13px] font-mono uppercase mt-1'>Invoice #: {invoiceNumber}</p>
                  <p className='text-gray-500 text-[13px] font-mono uppercase mt-0.5'>Issued By: {creatorDisplayName || user?.name}</p>
                </div>
              </div>
              <div className='text-left @2xl:text-right'>
                <h4 className='font-bold text-lg text-[#212529]'>{companySettings?.name || 'Green Collar Integrated Services'}</h4>
                <p className='text-sm text-gray-500 whitespace-pre-wrap'>{companySettings?.address || '12 Industrial Way, Ikeja\nLagos, Nigeria'}</p>
                {companySettings?.email && <p className='text-sm text-[#0F5132] font-medium mt-1'>{companySettings.email}</p>}
                {(creatorPhone || user?.phone || companySettings?.phone) && (
                  <p className='text-sm text-gray-500 mt-1'>{creatorPhone || user?.phone || companySettings?.phone}</p>
                )}
              </div>
            </div>
            
            <div className='grid grid-cols-2 gap-8 mb-10'>
              <div className='p-5 bg-[#F8F9FA] rounded-md border-l-4 border-[#0F5132] print:border-[#0F5132] print:bg-gray-50'>
                <h5 className='text-xs font-bold text-gray-400 uppercase mb-2 tracking-wider'>Billed To:</h5>
                <p className='font-bold text-base text-[#212529]'>{billTo || 'Client Name'}</p>
                {billToAddress && <p className='text-sm text-gray-600 whitespace-pre-wrap mt-1'>{billToAddress}</p>}
                {billToPhone && <p className='text-sm text-[#0F5132] font-medium mt-1'>Tel: {billToPhone}</p>}
              </div>
              <div className='flex justify-start @2xl:justify-end gap-6 @2xl:gap-12 items-center w-full @2xl:w-auto'>
                <div className='text-left @2xl:text-right'>
                  <h5 className='text-xs font-bold text-gray-400 uppercase mb-2 tracking-wider'>Issue Date:</h5>
                  <p className='text-sm font-semibold text-[#212529]'>{formatDate(issueDate) || '-'}</p>
                </div>
                <div className='text-left @2xl:text-right'>
                  <h5 className='text-xs font-bold text-gray-400 uppercase mb-2 tracking-wider'>Due Date:</h5>
                  <p className='text-sm font-semibold text-[#212529]'>{formatDate(dueDate) || '-'}</p>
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
                {allItems.length > 0 ? allItems.map((item) => (
                  <tr key={item.id} className="group hover:bg-gray-50 transition-colors">
                    <td className='py-4 text-gray-500 font-mono text-xs'>
                      {item.displayId}
                    </td>
                    <td className='py-4 font-medium text-[#212529]'>
                      {isPrinting || isProductNameLocked ? (
                        <div className="w-full p-1 -ml-1 text-[#212529] font-medium">{item.description}</div>
                      ) : (
                        <input 
                          type="text"
                          value={item.description}
                          onChange={(e) => {
                            setItemOverrides(prev => ({ ...prev, [item.id]: { ...prev[item.id], description: e.target.value } }));
                            setSavedDocId(null);
                          }}
                          className="w-full bg-transparent border border-transparent hover:border-gray-200 focus:border-transparent p-1 -ml-1 focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754] focus:bg-white rounded outline-none text-[#212529] font-medium transition-all print:p-0 print:overflow-visible print:block print:m-0 print:border-none"
                        />
                      )}
                    </td>
                    <td className='py-4 text-center font-medium'>
                      {isPrinting ? (
                        <div className="w-16 mx-auto p-1 text-center font-medium">{item.qty}</div>
                      ) : (
                        <input 
                          type="number"
                          min="0"
                          value={item.qty}
                          onChange={(e) => handleUpdateItemQty(item.id, e.target.value)}
                          className="w-16 bg-transparent border border-transparent hover:border-gray-200 focus:border-transparent p-1 focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754] focus:bg-white rounded outline-none text-center font-medium transition-all print:p-0 print:overflow-visible print:block print:m-0 print:border-none"
                        />
                      )}
                    </td>
                    <td className='py-4 text-right text-gray-600'>
                      <div className="flex items-center justify-end">
                        <span>{currency === 'NGN' ? '₦' : currency === 'USD' ? '$' : currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : ''}</span>
                        {isPrinting ? (
                          <div className="w-24 text-right p-1 ml-1 text-gray-600">{item.price}</div>
                        ) : (
                          <input 
                            type="number"
                            min="0"
                            value={item.price}
                            onChange={(e) => {
                              setItemOverrides(prev => ({ ...prev, [item.id]: { ...prev[item.id], price: parseFloat(e.target.value) || 0 } }));
                              setSavedDocId(null);
                            }}
                            className="w-24 text-right bg-transparent border border-transparent hover:border-gray-200 focus:border-transparent p-1 focus:ring-2 focus:border-[#0F5132] focus:ring-1 focus:ring-[#198754] focus:bg-white rounded outline-none text-gray-600 transition-all ml-1 print:p-0 print:overflow-visible print:block print:m-0 print:border-none"
                          />
                        )}
                      </div>
                    </td>
                    <td className='py-4 text-right font-bold text-[#212529]'>{formatCurrency(item.total)}</td>
                  </tr>
                )) : (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-gray-400 italic">No items added. Add items using the form to see them here.</td>
                  </tr>
                )}
              </tbody>
            </table></div>

            <div className='flex flex-col @2xl:flex-row justify-between items-start pt-6 mt-4 gap-8 @2xl:gap-0'>
              <div className='w-full @2xl:w-1/2 @2xl:pr-8'>
                {(activePaymentAccounts.length > 0 || notes) && (
                  <>
                    <h5 className='text-xs font-bold text-gray-400 uppercase mb-3 tracking-wider'>Payment Info & Notes</h5>
                    {activePaymentAccounts.length > 0 && (
                      <div className="space-y-2 mb-4">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {activePaymentAccounts.map((acc: any) => (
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
                    {notes && <p className='text-sm text-gray-600 whitespace-pre-wrap leading-relaxed'>{notes}</p>}
                  </>
                )}
                <div className="mt-6 pt-4 border-t border-gray-100 text-xs text-gray-500 italic">Please note: All payments are non-refundable once the order has been confirmed.</div>
              </div>
              <div className='w-full @2xl:w-72 space-y-3 shrink-0'>
                <div className='flex justify-between text-sm'>
                  <span className='text-gray-500'>Subtotal</span>
                  <span className='font-semibold'>{formatCurrency(subtotal)}</span>
                </div>
                {vatRate > 0 && (
                  <div className='flex justify-between text-sm'>
                    <span className='text-gray-500'>VAT ({vatRate}%)</span>
                    <span className='font-semibold'>{formatCurrency(vatAmount)}</span>
                  </div>
                )}
                <div className='flex justify-between text-xl pt-4 border-t-2 border-gray-200'>
                  <span className='font-black text-[#0F5132]'>Grand Total</span>
                  <span className='font-black text-[#0F5132]'>{formatCurrency(grandTotal)}</span>
                </div>
              </div>
            </div>
          </div>
      </PrintModal>
    </div>
  );
}
