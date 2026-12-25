/* global localStorage, window, document */
// Applies the saved theme before first paint to avoid a flash. Loaded as a file, not inline,
// so the Content Security Policy can forbid inline scripts.
try {
  var t = localStorage.getItem('pos-theme');
  if (t === 'dark' || (!t && window.matchMedia('(prefers-color-scheme: dark)').matches)) document.documentElement.classList.add('dark');
} catch {
  // Storage unavailable (private mode): fall back to the light theme.
}
