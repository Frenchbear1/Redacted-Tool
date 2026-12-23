// Starts a worker that inherits this page's security policy. (A worker loaded straight from a URL
// would not: the browser only applies the page's "no outside connections" rule to blob workers.)
export function sealedWorker(url, module = true) {
  const src = module ? `import ${JSON.stringify(url)};` : `importScripts(${JSON.stringify(url)});`;
  const b = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  return new Worker(b, module ? { type: 'module' } : undefined);
}
