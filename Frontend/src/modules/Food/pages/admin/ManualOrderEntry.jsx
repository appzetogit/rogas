import { useEffect, useState } from "react";
import { ShoppingBag, Search, User, Store, UserPlus } from "lucide-react";
import { adminClient } from "@food/api/axios";
import { adminAPI } from "@food/api";

export default function ManualOrderEntry() {
  const [form, setForm] = useState({
    customerId: "",
    customerLabel: "",
    restaurantId: "",
    items: [{ menuItemId: "", name: "", price: "", quantity: 1 }],
    deliveryAddress: { street: "", city: "", zipCode: "" },
    paymentMethod: "cash",
    note: ""
  });
  const [customerMode, setCustomerMode] = useState("existing"); // "existing" | "new"
  const [newCustomer, setNewCustomer] = useState({ name: "", phone: "" });
  const [customerSearch, setCustomerSearch] = useState("");
  const [customers, setCustomers] = useState([]);
  const [restaurants, setRestaurants] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    adminAPI.getRestaurants({ limit: 500 })
      .then((res) => {
        const list = res?.data?.data?.restaurants || res?.data?.data || [];
        setRestaurants(Array.isArray(list) ? list : []);
      })
      .catch(() => setRestaurants([]));
  }, []);

  const searchCustomers = async () => {
    if (!customerSearch.trim()) return;
    try {
      const res = await adminClient.get("/food/admin/customers", { params: { search: customerSearch, limit: 10 } });
      if (res?.data?.success) {
        const list = res.data.data?.customers || res.data.data?.users || [];
        setCustomers(Array.isArray(list) ? list : []);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const addItem = () => setForm(prev => ({ ...prev, items: [...prev.items, { menuItemId: "", name: "", price: "", quantity: 1 }] }));
  const removeItem = (idx) => setForm(prev => ({ ...prev, items: prev.items.filter((_, i) => i !== idx) }));
  const setItem = (idx, key, val) => setForm(prev => ({ ...prev, items: prev.items.map((item, i) => i === idx ? { ...item, [key]: val } : item) }));

  const total = form.items.reduce((sum, item) => sum + (parseFloat(item.price) || 0) * (parseInt(item.quantity) || 1), 0);

  const handleSubmit = async () => {
    setError("");
    setResult(null);
    if (customerMode === "existing" && !form.customerId) {
      setError("Select a customer first, or switch to New Customer");
      return;
    }
    if (customerMode === "new" && (!newCustomer.name.trim() || newCustomer.phone.replace(/\D/g, "").length < 7)) {
      setError("Enter the new customer's name and valid phone number");
      return;
    }
    if (!form.restaurantId) {
      setError("Select a restaurant / vendor first");
      return;
    }
    if (!form.items[0].name || !form.items[0].price) {
      setError("Add at least one item with name and price");
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        restaurantId: form.restaurantId,
        items: form.items.filter(i => i.name && i.price).map(i => ({
          menuItemId: i.menuItemId || undefined,
          name: i.name,
          price: parseFloat(i.price),
          quantity: parseInt(i.quantity) || 1
        })),
        deliveryAddress: form.deliveryAddress,
        paymentMethod: form.paymentMethod,
        note: form.note,
        currency: "PLN"
      };
      if (customerMode === "existing") {
        payload.customerId = form.customerId;
      } else {
        payload.newCustomer = { name: newCustomer.name.trim(), phone: newCustomer.phone.trim() };
      }
      const res = await adminClient.post("/food/admin/orders/manual", payload);
      if (res?.data?.success) {
        setResult(res.data.data);
        setForm({
          customerId: "",
          customerLabel: "",
          restaurantId: "",
          items: [{ menuItemId: "", name: "", price: "", quantity: 1 }],
          deliveryAddress: { street: "", city: "", zipCode: "" },
          paymentMethod: "cash",
          note: ""
        });
        setNewCustomer({ name: "", phone: "" });
        setCustomerSearch("");
        setCustomers([]);
      }
    } catch (e) {
      setError(e?.response?.data?.message || "Failed to create order");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F5F0] text-slate-900">
      <div className="bg-white border-b border-slate-200 px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#1F7A63]/10 flex items-center justify-center">
            <ShoppingBag className="w-5 h-5 text-[#1F7A63]" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Manual Order Entry</h1>
            <p className="text-sm text-slate-500">Create orders on behalf of customers</p>
          </div>
        </div>
      </div>

      <div className="px-6 py-6 max-w-2xl">
        {result && (
          <div className="mb-5 p-4 rounded-2xl bg-emerald-50 border border-emerald-200">
            <p className="font-bold text-emerald-800 mb-1">Order Created Successfully</p>
            <p className="text-sm text-emerald-700">Order ID: {result.order?.orderId || result.orderId}</p>
          </div>
        )}
        {error && (
          <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700 font-medium">
            {error}
          </div>
        )}

        <div className="space-y-5">
          {/* Customer Selection / New Customer */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-slate-900 flex items-center gap-2">
                <User className="w-4 h-4 text-[#1F7A63]" /> Customer
              </h3>
              <div className="flex gap-1.5 bg-slate-100 p-1 rounded-lg">
                <button
                  type="button"
                  onClick={() => setCustomerMode("existing")}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition ${customerMode === "existing" ? "bg-white text-slate-900 shadow-xs" : "text-slate-500"}`}
                >
                  Existing
                </button>
                <button
                  type="button"
                  onClick={() => setCustomerMode("new")}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition flex items-center gap-1 ${customerMode === "new" ? "bg-white text-slate-900 shadow-xs" : "text-slate-500"}`}
                >
                  <UserPlus className="w-3.5 h-3.5" /> New Customer
                </button>
              </div>
            </div>

            {customerMode === "existing" ? (
              <>
                <div className="flex gap-2 mb-3">
                  <input
                    value={customerSearch}
                    onChange={e => setCustomerSearch(e.target.value)}
                    onKeyDown={e => e.key === "Enter" && searchCustomers()}
                    placeholder="Search by name or phone..."
                    className="flex-1 px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-[#1F7A63]/30 focus:border-[#1F7A63] placeholder-slate-400"
                  />
                  <button type="button" onClick={searchCustomers} className="px-4 py-2 rounded-xl bg-[#1F7A63] text-white text-sm font-semibold hover:bg-[#175d4b]">
                    <Search className="w-4 h-4" />
                  </button>
                </div>
                {form.customerId && (
                  <p className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 mb-2">
                    Selected: {form.customerLabel || form.customerId}
                  </p>
                )}
                {customers.length > 0 && (
                  <div className="space-y-2 max-h-52 overflow-y-auto">
                    {customers.map(c => (
                      <button
                        type="button"
                        key={c._id}
                        onClick={() => {
                          const label = `${c.name || "Customer"}${c.phone ? ` (${c.phone})` : ""}`;
                          setForm(prev => ({ ...prev, customerId: c._id, customerLabel: label }));
                          setCustomers([]);
                          setCustomerSearch(label);
                        }}
                        className="w-full text-left p-3 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 transition"
                      >
                        <p className="text-sm font-semibold text-slate-900">{c.name || c.fullName || "Customer"}</p>
                        <p className="text-xs text-slate-500">{c.phone || "No phone"} {c.email ? `| ${c.email}` : ""}</p>
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Customer Name</label>
                  <input
                    value={newCustomer.name}
                    onChange={e => setNewCustomer(prev => ({ ...prev, name: e.target.value }))}
                    placeholder="Full name"
                    className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-[#1F7A63]/30"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Phone Number</label>
                  <input
                    value={newCustomer.phone}
                    onChange={e => setNewCustomer(prev => ({ ...prev, phone: e.target.value }))}
                    placeholder="e.g. 48123456789"
                    className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-[#1F7A63]/30"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Restaurant / Vendor */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
            <h3 className="font-semibold text-slate-900 mb-3 flex items-center gap-2">
              <Store className="w-4 h-4 text-[#1F7A63]" /> Restaurant / Vendor
            </h3>
            <select
              value={form.restaurantId}
              onChange={e => setForm(prev => ({ ...prev, restaurantId: e.target.value }))}
              className="w-full px-3 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-[#1F7A63]/30"
            >
              <option value="">Select a restaurant / vendor...</option>
              {restaurants.map(r => (
                <option key={r._id} value={r._id}>
                  {r.restaurantName || r.name || "Unnamed"} {r.city ? `(${r.city})` : ""}
                </option>
              ))}
            </select>
          </div>

          {/* Items */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-slate-900">Order Items</h3>
              <button type="button" onClick={addItem} className="text-xs text-[#1F7A63] hover:underline font-semibold">+ Add Item</button>
            </div>
            <div className="space-y-3">
              {form.items.map((item, idx) => (
                <div key={idx} className="flex gap-2 items-start">
                  <div className="flex-1 grid grid-cols-3 gap-2">
                    <input
                      value={item.name}
                      onChange={e => setItem(idx, "name", e.target.value)}
                      placeholder="Item name"
                      className="col-span-3 sm:col-span-1 px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-[#1F7A63]/30 placeholder-slate-400"
                    />
                    <input
                      type="number"
                      value={item.price}
                      onChange={e => setItem(idx, "price", e.target.value)}
                      placeholder="Price"
                      className="px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-[#1F7A63]/30 placeholder-slate-400"
                    />
                    <input
                      type="number"
                      value={item.quantity}
                      onChange={e => setItem(idx, "quantity", e.target.value)}
                      placeholder="Qty"
                      min={1}
                      className="px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-[#1F7A63]/30"
                    />
                  </div>
                  {form.items.length > 1 && (
                    <button type="button" onClick={() => removeItem(idx)} className="mt-2 text-slate-400 hover:text-red-600 text-xs">Remove</button>
                  )}
                </div>
              ))}
            </div>
            <div className="mt-3 pt-3 border-t border-slate-100 flex justify-between">
              <span className="text-sm text-slate-500">Order Total</span>
              <span className="font-bold text-slate-900">PLN {total.toFixed(2)}</span>
            </div>
          </div>

          {/* Delivery Address */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
            <h3 className="font-semibold text-slate-900 mb-3">Delivery Address</h3>
            <div className="grid grid-cols-1 gap-3">
              {[["street", "Street Address"], ["city", "City"], ["zipCode", "Zip Code"]].map(([key, label]) => (
                <div key={key}>
                  <label className="block text-xs text-slate-500 mb-1">{label}</label>
                  <input
                    value={form.deliveryAddress[key]}
                    onChange={e => setForm(prev => ({ ...prev, deliveryAddress: { ...prev.deliveryAddress, [key]: e.target.value } }))}
                    className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-[#1F7A63]/30"
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Payment & Note */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
            <h3 className="font-semibold text-slate-900 mb-3">Payment & Notes</h3>
            <div className="grid grid-cols-2 gap-3 mb-3">
              {[["cash", "Cash"], ["card", "Card"], ["wallet", "Wallet"], ["bank_transfer", "Bank Transfer"]].map(([val, label]) => (
                <button
                  type="button"
                  key={val}
                  onClick={() => setForm(prev => ({ ...prev, paymentMethod: val }))}
                  className={"py-2 rounded-xl text-sm font-semibold transition border " +
                    (form.paymentMethod === val ? "bg-[#1F7A63] text-white border-[#1F7A63]" : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100")}
                >
                  {label}
                </button>
              ))}
            </div>
            <textarea
              value={form.note}
              onChange={e => setForm(prev => ({ ...prev, note: e.target.value }))}
              rows={2}
              placeholder="Internal note (optional)..."
              className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-900 text-sm focus:outline-none resize-none placeholder-slate-400"
            />
          </div>

          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting}
            className="w-full py-3 rounded-2xl bg-[#1F7A63] text-white font-bold hover:bg-[#175d4b] transition text-base disabled:opacity-50"
          >
            {submitting ? "Creating Order..." : "Create Manual Order"}
          </button>
        </div>
      </div>
    </div>
  );
}
