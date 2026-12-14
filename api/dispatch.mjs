import handle from '../server.mjs';

export default function dispatch(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/dispatch') {
    const path = url.searchParams.get('__pathname');
    url.searchParams.delete('__pathname');
    req.url = '/' + (path ?? '').replace(/^\/+/, '') + url.search;
  }
  return handle(req, res);
}
