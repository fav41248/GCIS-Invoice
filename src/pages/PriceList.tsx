import React, { useEffect, useState, useMemo } from 'react';
import { supabase } from '../supabase';
import { useAuth } from '../AuthContext';
import { uploadFileToGoogleDrive, compressFileToDataUrl } from '../lib/drive';
import { compressImage } from '../lib/imageCompressor';
import { Trash2, Edit2, Search, Download, Tag, ArrowUpDown, ChevronLeft, ChevronRight, CheckCircle2, AlertCircle, Image as ImageIcon, Upload } from 'lucide-react';
import toast from 'react-hot-toast';
import { exportToCSV } from '../lib/utils';
import { Navigate } from 'react-router-dom';

export default function PriceList() {
  const { user, isAdmin, isAuditor, isSalesRep, isSalesAgent, isStoreKeeper, canViewWholesale, hasPackages } = useAuth();
  if (isAuditor) {
    return <Navigate to="/audit" replace />;
  }
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  
  const [isEditing, setIsEditing] = useState(false);
  const [editId, setEditId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [available, setAvailable] = useState<boolean>(true);
  const [price, setPrice] = useState('');
  const [wholesalePriceBronze, setWholesalePriceBronze] = useState('');
  const [wholesalePriceSilver, setWholesalePriceSilver] = useState('');
  const [wholesalePriceGold, setWholesalePriceGold] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [imageChanged, setImageChanged] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const [selectedCategory, setSelectedCategory] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'available' | 'unavailable'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [sortField, setSortField] = useState('name');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 25;

  const categories = useMemo(() => {
    const cats = items
      .map(item => (typeof item.category === 'string' ? item.category.trim() : ''))
      .filter(Boolean);
    const unique = [...new Set(cats)].sort((a, b) => a.localeCompare(b));
    if (unique.length > 0) return unique;
    return ['Batteries', 'Charge Controllers', 'Inverters', 'Mounting & Accessories', 'Solar Panels', 'General'];
  }, [items]);

  useEffect(() => {
    if (!user) return;
    
    // Purge old oversized local storage cache to permanently free user browser space
    try {
      localStorage.removeItem('gcis_cached_products');
    } catch {}

    // Fetch fresh product list directly from Supabase (sub-millisecond indexed queries, unlimited reads)
    const fetchProducts = async () => {
      try {
        const { data, error } = await supabase
          .from('products')
          .select('*')
          .order('name', { ascending: true });

        if (error) throw error;

        if (data && data.length > 0) {
          const formatted = data.map((p: any) => ({
            id: p.id,
            name: p.name,
            description: p.description,
            category: p.category,
            price: Number(p.price || 0),
            wholesalePriceBronze: p.wholesale_price_bronze != null ? Number(p.wholesale_price_bronze) : null,
            wholesalePriceSilver: p.wholesale_price_silver != null ? Number(p.wholesale_price_silver) : null,
            wholesalePriceGold: p.wholesale_price_gold != null ? Number(p.wholesale_price_gold) : null,
            available: p.available !== false,
            imageUrl: p.image_url || '',
            createdAt: p.created_at
          }));
          setItems(formatted);
        }
      } catch (error: any) {
        console.warn('Supabase product fetch warning:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchProducts();
  }, [user]);

  const handleProductImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingImage(true);
    try {
      // 1. Automatically compress the product picture to ultra-compact WebP (< 40KB)
      const compressed = await compressImage(file, {
        maxWidth: 500,
        maxHeight: 500,
        initialQuality: 0.58,
        maxSizeBytes: 40 * 1024
      });

      try {
        const result = await uploadFileToGoogleDrive(compressed.file);
        setImageUrl(result.webViewLink || result.thumbnailLink || '');
        setImageChanged(true);
        toast.success(`Product image compressed (${compressed.savingsPercent}% saved) and uploaded to Google Drive!`);
      } catch (driveErr) {
        // Fallback to high-quality compressed image stored directly in database
        setImageUrl(compressed.dataUrl);
        setImageChanged(true);
        toast.success(`Product image compressed (${compressed.savingsPercent}% saved) and saved securely!`);
      }
    } catch (error: any) {
      toast.error('Failed to upload image: ' + (error.message || error));
    } finally {
      setUploadingImage(false);
    }
  };

  const saveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving || uploadingImage) return;

    const trimmedName = name.trim();
    if (!trimmedName) {
      toast.error('Please enter a product name');
      return;
    }
    const finalCategory = category.trim();
    if (!finalCategory) {
      toast.error('Please select or enter a category');
      return;
    }

    const numericPrice = Number(price);
    if (!Number.isFinite(numericPrice) || numericPrice < 0) {
      toast.error('Please enter a valid unit price');
      return;
    }

    const parseOptionalPrice = (val: string) => {
      if (val === '' || val === null || val === undefined) return null;
      const num = Number(val);
      return Number.isFinite(num) ? num : null;
    };

    setIsSaving(true);
    try {
      const baseFields: any = {
        name: trimmedName,
        description: description.trim(),
        category: finalCategory,
        price: numericPrice,
        available: available,
        wholesale_price_bronze: parseOptionalPrice(wholesalePriceBronze),
        wholesale_price_silver: parseOptionalPrice(wholesalePriceSilver),
        wholesale_price_gold: parseOptionalPrice(wholesalePriceGold),
      };

      let savedRow: any = null;

      if (editId) {
        if (imageChanged) {
          baseFields.image_url = imageUrl.trim() || null;
        }
        const { data: updatedRows, error: supaErr } = await supabase
          .from('products')
          .update(baseFields)
          .eq('id', editId)
          .select();

        if (supaErr) throw supaErr;
        if (!updatedRows || updatedRows.length === 0) {
          throw new Error('Item could not be updated in the database.');
        }
        savedRow = updatedRows[0];
      } else {
        const newId = `item_${Date.now()}`;
        const insertPayload = {
          id: newId,
          ...baseFields,
          image_url: imageUrl.trim() || null
        };
        const { data: insertedRows, error: supaErr } = await supabase
          .from('products')
          .insert(insertPayload)
          .select();

        if (supaErr) throw supaErr;
        savedRow = insertedRows?.[0] || insertPayload;
      }

      const newItem = {
        id: savedRow.id,
        name: savedRow.name,
        description: savedRow.description || '',
        category: savedRow.category || finalCategory,
        price: Number(savedRow.price || 0),
        available: savedRow.available !== false,
        imageUrl: savedRow.image_url || '',
        wholesalePriceBronze: savedRow.wholesale_price_bronze != null ? Number(savedRow.wholesale_price_bronze) : null,
        wholesalePriceSilver: savedRow.wholesale_price_silver != null ? Number(savedRow.wholesale_price_silver) : null,
        wholesalePriceGold: savedRow.wholesale_price_gold != null ? Number(savedRow.wholesale_price_gold) : null
      };

      setItems(prev => {
        const existingIdx = prev.findIndex(p => p.id === newItem.id);
        let next;
        if (existingIdx >= 0) {
          next = [...prev];
          next[existingIdx] = newItem;
        } else {
          next = [...prev, newItem].sort((a, b) => a.name.localeCompare(b.name));
        }
        return next;
      });

      toast.success(editId ? 'Item updated successfully' : 'Item added successfully');
      resetForm();
    } catch (error: any) {
      toast.error('Failed to save item: ' + (error.message || error));
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleAvailability = async (id: string, newAvailable: boolean) => {
    try {
      const { error } = await supabase
        .from('products')
        .update({ available: newAvailable })
        .eq('id', id);

      if (error) throw error;

      setItems(prev => prev.map(p => p.id === id ? { ...p, available: newAvailable } : p));
      toast.success(newAvailable ? 'Marked as Available' : 'Marked as Out of Stock');
    } catch (error: any) {
      toast.error('Failed to update availability: ' + (error.message || error));
    }
  };

  const deleteItem = async (id: string) => {
    if (window.confirm('Are you sure you want to delete this item?')) {
      try {
        const { error } = await supabase.from('products').delete().eq('id', id);
        if (error) throw error;

        setItems(prev => prev.filter(p => p.id !== id));
        toast.success('Item deleted successfully');
      } catch (error: any) {
        toast.error('Failed to delete item: ' + (error.message || error));
      }
    }
  };

  const handleEdit = (item: any) => {
    setEditId(item.id);
    setName(item.name || '');
    setDescription(item.description || '');
    const itemCat = (item.category || '').trim();
    setCategory(itemCat);
    setAvailable(item.available !== false);
    setPrice(item.price != null ? String(item.price) : '0');
    setWholesalePriceBronze(item.wholesalePriceBronze != null ? String(item.wholesalePriceBronze) : (item.wholesalePrice != null ? String(item.wholesalePrice) : ''));
    setWholesalePriceSilver(item.wholesalePriceSilver != null ? String(item.wholesalePriceSilver) : (item.wholesalePrice != null ? String(item.wholesalePrice) : ''));
    setWholesalePriceGold(item.wholesalePriceGold != null ? String(item.wholesalePriceGold) : (item.wholesalePrice != null ? String(item.wholesalePrice) : ''));
    setImageUrl(item.imageUrl || '');
    setImageChanged(false);
    setIsEditing(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const resetForm = () => {
    setEditId('');
    setName('');
    setDescription('');
    setCategory('');
    setAvailable(true);
    setPrice('');
    setWholesalePriceBronze('');
    setWholesalePriceSilver('');
    setWholesalePriceGold('');
    setImageUrl('');
    setImageChanged(false);
    setIsEditing(false);
  };

  const handleSort = (field: string) => {
    if (sortField === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortOrder('asc');
    }
  };

  const filteredAndSortedItems = useMemo(() => {
    let result = [...items];
    if (selectedCategory) {
      result = result.filter(item => item.category === selectedCategory);
    }

    if (statusFilter === 'available') {
      result = result.filter(item => item.available !== false);
    } else if (statusFilter === 'unavailable') {
      result = result.filter(item => item.available === false);
    }
    
    if (searchTerm) {
      const lower = searchTerm.toLowerCase();
      result = result.filter(item => 
        item.name?.toLowerCase().includes(lower) || 
        item.description?.toLowerCase().includes(lower)
      );
    }
    
    result.sort((a, b) => {
      let aVal = a[sortField];
      let bVal = b[sortField];
      
      if (sortField === 'price') {
        aVal = Number(aVal) || 0;
        bVal = Number(bVal) || 0;
      } else if (sortField === 'available') {
        aVal = a.available !== false ? 1 : 0;
        bVal = b.available !== false ? 1 : 0;
      } else {
        aVal = String(aVal || '').toLowerCase();
        bVal = String(bVal || '').toLowerCase();
      }

      if (aVal < bVal) return sortOrder === 'asc' ? -1 : 1;
      if (aVal > bVal) return sortOrder === 'asc' ? 1 : -1;
      return 0;
    });
    
    return result;
  }, [items, searchTerm, selectedCategory, statusFilter, sortField, sortOrder]);

  const totalPages = Math.ceil(filteredAndSortedItems.length / itemsPerPage);
  const currentItems = filteredAndSortedItems.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const handleExport = () => {
    const dataToExport = filteredAndSortedItems.map(item => {
      const row: any = {
        'Service/Product Name': item.name,
        'Category': item.category || '',
        'Description': item.description || '',
        'Availability': item.available !== false ? 'Available' : 'Unavailable',
        'Unit Price (₦)': item.price || 0,
        'Image URL': item.imageUrl || ''
      };
      if (canViewWholesale) {
        row['Wholesale Bronze (₦)'] = item.wholesalePriceBronze || item.wholesalePrice || 0;
        row['Wholesale Silver (₦)'] = item.wholesalePriceSilver || item.wholesalePrice || 0;
        row['Wholesale Gold (₦)'] = item.wholesalePriceGold || item.wholesalePrice || 0;
      }
      return row;
    });
    exportToCSV(dataToExport, `pricelist_export_${new Date().toISOString().split('T')[0]}.csv`);
    toast.success('Price list exported successfully');
  };

  return (
    <div className="p-8 max-w-7xl mx-auto w-full space-y-6">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Tag className="w-6 h-6 text-[#198754]" /> Price List & Product Catalog
          </h1>
          <p className="text-sm text-gray-500">Browse products, wholesale tiers, stock status, and product images.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
          <select
            className="border border-gray-300 rounded-md px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-[#198754] outline-none"
            value={selectedCategory}
            onChange={(e) => { setSelectedCategory(e.target.value); setCurrentPage(1); }}
          >
            <option value="">All Categories</option>
            {categories.map(cat => (
              <option key={cat} value={cat}>{cat}</option>
            ))}
          </select>
          <select
            className="border border-gray-300 rounded-md px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-[#198754] outline-none"
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value as any); setCurrentPage(1); }}
          >
            <option value="all">All Stock Status</option>
            <option value="available">In Stock</option>
            <option value="unavailable">Out of Stock</option>
          </select>
          <div className="relative flex-1 md:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input 
              type="text"
              placeholder="Search products..."
              className="w-full pl-9 pr-4 py-2 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-[#198754] outline-none"
              value={searchTerm}
              onChange={(e) => { setSearchTerm(e.target.value); setCurrentPage(1); }}
            />
          </div>
          {(isAdmin || isStoreKeeper) && (
            <button onClick={handleExport} className="flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 text-gray-700 rounded-md text-sm font-medium hover:bg-gray-50 transition-colors whitespace-nowrap shadow-sm">
              <Download className="w-4 h-4" />
              Export CSV
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {(isAdmin || isStoreKeeper) && (<div className="lg:col-span-1">
          <form onSubmit={saveItem} className="bg-white p-6 rounded-md border border-gray-200 shadow-sm sticky top-6 space-y-4">
            <h2 className="text-lg font-semibold mb-4 border-b pb-2">{isEditing ? 'Edit Item' : 'Add New Item'}</h2>
            
            <div>
              <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">Service / Product Name *</label>
              <input required type="text" className="w-full border border-gray-300 rounded p-2 text-sm focus:ring-2 focus:ring-[#198754] outline-none" value={name} onChange={e => setName(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">Category *</label>
              <select
                required
                className="w-full border border-gray-300 rounded p-2 text-sm focus:ring-2 focus:ring-[#198754] outline-none bg-white cursor-pointer"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="">-- Select Category --</option>
                {category && !categories.includes(category) && (
                  <option value={category}>{category}</option>
                )}
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">Stock Availability</label>
              <select
                className={`w-full border rounded p-2 text-sm font-medium outline-none cursor-pointer ${
                  available 
                    ? 'border-emerald-300 bg-emerald-50/50 text-emerald-800 focus:ring-2 focus:ring-[#198754]' 
                    : 'border-red-300 bg-red-50/50 text-red-800 focus:ring-2 focus:ring-red-400'
                }`}
                value={available ? 'available' : 'unavailable'}
                onChange={(e) => setAvailable(e.target.value === 'available')}
              >
                <option value="available">● Available (In Stock)</option>
                <option value="unavailable">● Unavailable (Out of Stock)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">Product Image (Saved to Company Drive)</label>
              <div className="flex items-center gap-2">
                <input 
                  type="file" 
                  accept="image/*" 
                  onChange={handleProductImageUpload} 
                  disabled={uploadingImage}
                  className="w-full text-xs text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-emerald-50 file:text-emerald-700 hover:file:bg-emerald-100 cursor-pointer" 
                />
              </div>
              {uploadingImage && <p className="text-xs text-blue-600 mt-1">Uploading image to Google Drive...</p>}
              {imageUrl && (
                <div className="mt-2 flex items-center gap-2">
                  <img src={imageUrl} alt="Preview" className="w-12 h-12 object-cover rounded border" />
                  <span className="text-xs text-emerald-600 font-medium">Image linked successfully</span>
                </div>
              )}
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">Description (Optional)</label>
              <textarea rows={2} className="w-full border border-gray-300 rounded p-2 text-sm focus:ring-2 focus:ring-[#198754] outline-none" value={description} onChange={e => setDescription(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">Wholesale Bronze (₦)</label>
              <input type="number" min="0" step="0.01" className="w-full border border-gray-300 rounded p-2 text-sm focus:ring-2 focus:ring-[#198754] outline-none" value={wholesalePriceBronze} onChange={e => setWholesalePriceBronze(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">Wholesale Silver (₦)</label>
              <input type="number" min="0" step="0.01" className="w-full border border-gray-300 rounded p-2 text-sm focus:ring-2 focus:ring-[#198754] outline-none" value={wholesalePriceSilver} onChange={e => setWholesalePriceSilver(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">Wholesale Gold (₦)</label>
              <input type="number" min="0" step="0.01" className="w-full border border-gray-300 rounded p-2 text-sm focus:ring-2 focus:ring-[#198754] outline-none" value={wholesalePriceGold} onChange={e => setWholesalePriceGold(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">Unit Price (₦) *</label>
              <input required type="number" min="0" step="0.01" className="w-full border border-gray-300 rounded p-2 text-sm focus:ring-2 focus:ring-[#198754] outline-none" value={price} onChange={e => setPrice(e.target.value)} />
            </div>

            <div className="pt-2 flex gap-3">
              {isEditing && (
                <button type="button" onClick={resetForm} disabled={isSaving} className="flex-1 bg-gray-100 text-gray-700 py-2 rounded-md font-medium hover:bg-gray-200 transition-colors text-sm disabled:opacity-50">
                  Cancel
                </button>
              )}
              <button type="submit" disabled={isSaving || uploadingImage} className="flex-1 bg-[#198754] text-white py-2 rounded-md font-medium hover:bg-[#0F5132] transition-colors text-sm shadow-sm disabled:opacity-50 disabled:cursor-not-allowed">
                {isSaving ? (isEditing ? 'Updating...' : 'Saving...') : (isEditing ? 'Update Item' : 'Save Item')}
              </button>
            </div>
          </form>
        </div>)}

        <div className={(isAdmin || isStoreKeeper) ? "lg:col-span-2" : "lg:col-span-3"}>
          <div className="bg-white rounded-md border border-gray-200 shadow-sm overflow-x-auto">
            <table className="w-full text-left text-sm min-w-[500px]">
              <thead className="bg-gray-50 border-b border-gray-200">
                <tr>
                  <th className="px-6 py-4 font-bold text-gray-600 cursor-pointer hover:bg-gray-100 transition-colors" onClick={() => handleSort('name')}>
                    <div className="flex items-center gap-1">Item Details <ArrowUpDown className="w-3 h-3 opacity-50" /></div>
                  </th>
                  <th className="px-6 py-4 font-bold text-gray-600 cursor-pointer hover:bg-gray-100 transition-colors" onClick={() => handleSort('category')}>
                    <div className="flex items-center gap-1">Category <ArrowUpDown className="w-3 h-3 opacity-50" /></div>
                  </th>
                  <th className="px-6 py-4 font-bold text-gray-600 cursor-pointer hover:bg-gray-100 transition-colors" onClick={() => handleSort('available')}>
                    <div className="flex items-center gap-1">Availability <ArrowUpDown className="w-3 h-3 opacity-50" /></div>
                  </th>
                  {canViewWholesale && (
                    isAdmin ? (
                      <th className="px-6 py-4 font-bold text-gray-600">
                        <div className="flex items-center gap-1">Wholesale (B / S / G)</div>
                      </th>
                    ) : isSalesAgent ? (
                      <th className="px-6 py-4 font-bold text-gray-600">
                        <div className="flex items-center gap-1">Wholesale Price</div>
                      </th>
                    ) : (
                      <th className="px-6 py-4 font-bold text-gray-600">
                        <div className="flex items-center gap-1">Wholesale Price</div>
                      </th>
                    )
                  )}
                  <th className="px-6 py-4 font-bold text-gray-600 cursor-pointer hover:bg-gray-100 transition-colors text-right" onClick={() => handleSort('price')}>
                    <div className="flex items-center justify-end gap-1">Unit Price <ArrowUpDown className="w-3 h-3 opacity-50" /></div>
                  </th>
                  {(isAdmin || isStoreKeeper) && (
                    <th className="px-6 py-4 font-bold text-gray-600 text-right">Actions</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading ? (
                   [...Array(4)].map((_, i) => (
                    <tr key={`skeleton-${i}`}>
                      <td colSpan={canViewWholesale ? (isAdmin ? 6 : 5) : 4} className="px-6 py-4 text-center text-gray-400">Loading...</td>
                    </tr>
                  ))
                ) : currentItems.length === 0 ? (
                  <tr>
                    <td colSpan={canViewWholesale ? (isAdmin ? 6 : 5) : 4} className="px-6 py-12 text-center text-gray-500">
                      No products found.
                    </td>
                  </tr>
                ) : (
                  currentItems.map((item) => (
                    <tr key={item.id} className="hover:bg-gray-50 transition-colors">
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-3">
                          {item.imageUrl ? (
                            <img src={item.imageUrl} alt={item.name} className="w-10 h-10 object-cover rounded-md border border-gray-200 shadow-sm shrink-0" />
                          ) : (
                            <div className="w-10 h-10 bg-emerald-50 text-emerald-700 rounded-md border border-emerald-200 flex items-center justify-center font-bold text-xs shrink-0">
                              {item.name?.substring(0, 2).toUpperCase()}
                            </div>
                          )}
                          <div>
                            <span className="font-semibold text-gray-900 block">{item.name}</span>
                            {item.description && <span className="text-xs text-gray-500 line-clamp-1">{item.description}</span>}
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 text-gray-600">
                        <span className="bg-gray-100 text-gray-700 px-2.5 py-1 rounded-full text-xs font-medium">
                          {item.category || 'General'}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        {(isAdmin || isStoreKeeper) ? (
                          <button
                            onClick={() => handleToggleAvailability(item.id, item.available === false)}
                            className={`px-3 py-1 rounded-full text-xs font-bold transition-colors cursor-pointer flex items-center gap-1 ${
                              item.available !== false 
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100' 
                                : 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100'
                            }`}
                            title="Click to toggle availability"
                          >
                            {item.available !== false ? <CheckCircle2 className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
                            {item.available !== false ? 'Available' : 'Out of Stock'}
                          </button>
                        ) : (
                          <span className={`px-3 py-1 rounded-full text-xs font-bold ${
                            item.available !== false ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
                          }`}>
                            {item.available !== false ? 'Available' : 'Out of Stock'}
                          </span>
                        )}
                      </td>
                      {canViewWholesale && (
                        <td className="px-6 py-4 text-gray-700 text-sm font-mono">
                          {isAdmin ? (
                            <div className="text-xs space-y-0.5">
                              <div><span className="font-semibold text-orange-800">B:</span> ₦{Number(item.wholesalePriceBronze || item.wholesalePrice || 0).toLocaleString()}</div>
                              <div><span className="font-semibold text-slate-700">S:</span> ₦{Number(item.wholesalePriceSilver || item.wholesalePrice || 0).toLocaleString()}</div>
                              <div><span className="font-semibold text-amber-800">G:</span> ₦{Number(item.wholesalePriceGold || item.wholesalePrice || 0).toLocaleString()}</div>
                            </div>
                          ) : isSalesAgent ? (
                            <span>
                              ₦{Number(
                                (user?.pricingTier === 'gold' 
                                  ? item.wholesalePriceGold 
                                  : user?.pricingTier === 'silver' 
                                  ? item.wholesalePriceSilver 
                                  : item.wholesalePriceBronze) || item.wholesalePrice || 0
                              ).toLocaleString()}
                            </span>
                          ) : (
                            <span>₦{Number(item.wholesalePriceBronze || item.wholesalePrice || 0).toLocaleString()}</span>
                          )}
                        </td>
                      )}
                      <td className="px-6 py-4 text-gray-900 font-bold text-right font-mono">
                        ₦{Number(item.price || 0).toLocaleString()}
                      </td>
                      {(isAdmin || isStoreKeeper) && (
                        <td className="px-6 py-4 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <button onClick={() => handleEdit(item)} className="p-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-md transition-colors" title="Edit Item">
                              <Edit2 className="w-4 h-4" />
                            </button>
                            <button onClick={() => deleteItem(item.id)} className="p-1.5 bg-red-50 hover:bg-red-100 text-red-600 rounded-md transition-colors" title="Delete Item">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between mt-4 bg-white p-4 rounded-md border border-gray-200 shadow-sm">
              <span className="text-sm text-gray-500">
                Page {currentPage} of {totalPages} ({filteredAndSortedItems.length} items total)
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setCurrentPage(p => Math.max(p - 1, 1))}
                  disabled={currentPage === 1}
                  className="p-2 border rounded-md disabled:opacity-50 hover:bg-gray-50"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setCurrentPage(p => Math.min(p + 1, totalPages))}
                  disabled={currentPage === totalPages}
                  className="p-2 border rounded-md disabled:opacity-50 hover:bg-gray-50"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
