// The language links point at the same page in another language. The page's query and hash (the search,
// the page number, the scene id) are only known here, in the browser: add them so switching language
// keeps the visitor where they were. Nothing is remembered: the language is in the address.
for (const link of document.querySelectorAll<HTMLAnchorElement>('a[data-keep-query]')) {
  const url = new URL(link.href);
  url.search = location.search;
  url.hash = location.hash;
  link.href = url.pathname + url.search + url.hash;
}
