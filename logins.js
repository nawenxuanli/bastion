const { getDomain } = require('tldts-experimental');
const PRIVATE = { allowPrivateDomains: true }; // github.io, blogspot.com and the like count as public suffixes too

// A login saved on a related address: with or without www., or a subdomain / parent domain of it (login.example.com
// and example.com), on the same registrable domain, so co.uk or github.io never count as a parent site.
// An https login never goes to an http page. IP addresses and single names only match themselves.
function related(saved, page) {
  if (!saved || !page || saved === page) return false;
  const s = new URL(saved), p = new URL(page);
  if (s.protocol === 'https:' && p.protocol === 'http:') return false;
  const a = s.hostname.replace(/^www\./, ''), b = p.hostname.replace(/^www\./, '');
  if (a === b) return true;
  const plain = (h) => h.includes('.') && !/^[\d.]+$/.test(h) && !h.includes(':');
  const site = getDomain(a, PRIVATE);
  return plain(a) && plain(b) && !!site && site === getDomain(b, PRIVATE) && (a.endsWith('.' + b) || b.endsWith('.' + a));
}

module.exports = { related };
