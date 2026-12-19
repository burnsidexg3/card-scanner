// Apply the saved look before the page paints: dark (default), light, or auto (follow the phone).
// Its own file (not inline) so the content security policy can forbid inline scripts.
try { var t = localStorage.getItem('card-scanner-theme'); if (t === 'light' || t === 'dark' || t === 'auto') document.documentElement.dataset.theme = t; } catch (e) {}
