/* Wires the email/phone links on the contact page from brand data (no inline
   handlers, no hard-coded contact strings in the HTML). */
(function () {
  const WH = window.WH;
  const email = document.getElementById('emailLink');
  const phone = document.getElementById('phoneLink');
  if (email) { email.href = 'mailto:' + WH.brand.email; email.textContent = WH.brand.email; }
  if (phone) { phone.href = WH.brand.phoneHref; phone.textContent = WH.brand.phone; }
})();
