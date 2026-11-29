/* The Witching Hour — demo-side persistence (venue layer, no core change).
   Corporate enquiries and issued vouchers are stored in localStorage, shared
   across the site's same-origin pages: the Contact form and Vouchers shop write
   here, and the Back Office page (office.html) reads them back. This is the
   "faked but persistent" store the brief asks for — it survives reloads within
   this browser and is deliberately NOT the real bookings database. Nothing is
   emailed; nothing leaves the browser.

   Every read/write is wrapped: in a private window or with storage blocked it
   degrades to an in-memory store for the session rather than throwing. */
(function () {
  const KEY = 'wh-demo-store-v1';
  let memory = null; // fallback when localStorage is unavailable

  function read() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return normalise(JSON.parse(raw));
    } catch (e) { /* fall through to memory */ }
    return memory ? normalise(memory) : { enquiries: [], vouchers: [] };
  }
  function write(data) {
    memory = data;
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* memory keeps it for the session */ }
  }
  function normalise(d) {
    return { enquiries: Array.isArray(d?.enquiries) ? d.enquiries : [], vouchers: Array.isArray(d?.vouchers) ? d.vouchers : [] };
  }

  const id = (prefix) => prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  function voucherCode() {
    const alpha = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes
    let s = '';
    for (let i = 0; i < 6; i++) s += alpha[Math.floor(Math.random() * alpha.length)];
    return 'WH-' + s;
  }

  const ENQUIRY_STATUSES = ['new', 'quoted', 'confirmed'];

  window.WHStore = {
    ENQUIRY_STATUSES,

    /* ---- Corporate enquiries ---------------------------------------- */
    addEnquiry(fields) {
      const d = read();
      const rec = { id: id('enq'), status: 'new', created: Date.now(), ...fields };
      d.enquiries.unshift(rec);
      write(d);
      return rec;
    },
    listEnquiries() { return read().enquiries; },
    setEnquiryStatus(enqId, status) {
      if (!ENQUIRY_STATUSES.includes(status)) return null;
      const d = read();
      const rec = d.enquiries.find((e) => e.id === enqId);
      if (!rec) return null;
      rec.status = status;
      write(d);
      return rec;
    },

    /* ---- Vouchers ---------------------------------------------------- */
    // Returns the issued voucher record, including its code.
    addVoucher(fields) {
      const d = read();
      const rec = { id: id('vch'), code: voucherCode(), created: Date.now(), redeemed: false, ...fields };
      d.vouchers.unshift(rec);
      write(d);
      return rec;
    },
    listVouchers() { return read().vouchers; },
    findVoucherByCode(code) {
      const needle = (code || '').trim().toUpperCase();
      if (!needle) return null;
      return read().vouchers.find((v) => v.code === needle) ?? null;
    },
    setVoucherRedeemed(vchId, redeemed) {
      const d = read();
      const rec = d.vouchers.find((v) => v.id === vchId);
      if (!rec) return null;
      rec.redeemed = !!redeemed;
      rec.redeemedAt = redeemed ? Date.now() : null;
      write(d);
      return rec;
    },

    /* ---- Demo housekeeping ------------------------------------------ */
    clear() { memory = { enquiries: [], vouchers: [] }; try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ } },
    counts() { const d = read(); return { enquiries: d.enquiries.length, vouchers: d.vouchers.length }; },
  };
})();
