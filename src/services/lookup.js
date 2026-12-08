import { HttpError } from '../utils/errors.js';

const lookupTimeout=8000;

export async function bookCover(id, fetcher = fetch) {
  try {
    const response = await fetcher('https://covers.openlibrary.org/b/id/' + id + '-M.jpg?default=false', {
      signal: AbortSignal.timeout(lookupTimeout)
    });
    if (response.status === 404) throw new HttpError(404, 'Cover unavailable.');
    const type = response.headers.get('content-type')?.split(';')[0];
    if (!response.ok || !['image/jpeg', 'image/png', 'image/webp'].includes(type)) throw new Error('Unexpected cover response');
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 512000) throw new Error('Cover too large');
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    return { type, data: Buffer.concat(chunks, bytes) };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, 'Cover temporarily unavailable.');
  }
}

export function bookLookup(fetcher = fetch) {
  const cache = new Map();
  return async isbn => {
    const saved = cache.get(isbn);
    if (saved?.expires > Date.now()) return saved.value;
    let data;
    try {
      const response = await fetcher('https://openlibrary.org/api/books?format=json&jscmd=data&bibkeys=ISBN:' + isbn, {
        signal: AbortSignal.timeout(lookupTimeout),
        headers: process.env.OPEN_LIBRARY_CONTACT
          ? { 'User-Agent': 'LibTrack-ELEC3/1.0 (' + process.env.OPEN_LIBRARY_CONTACT + ')' }
          : {}
      });
      if (!response.ok) throw new Error('Upstream ' + response.status);
      data = (await response.json())?.['ISBN:' + isbn];
      if (data && (typeof data.title!=='string' ||
        (data.authors!=null && !Array.isArray(data.authors)) ||
        (data.publishers!=null && !Array.isArray(data.publishers)))) {
        throw new Error('Invalid Open Library metadata.');
      }
    } catch {
      throw new HttpError(503, 'Open Library is temporarily unavailable. You can enter the book manually.');
    }
    if (!data) throw new HttpError(404, 'No metadata found for this ISBN. You can enter the book manually.');
    const cover = /\/id\/(\d+)-[SML]\./.exec(data.cover?.medium ?? '')?.[1];
    const names = entries => (entries ?? []).map(item=>item?.name).filter(name=>typeof name==='string');
    const value = { title: data.title, author: names(data.authors).join(', '),
      publisher: [...names(data.publishers), data.publish_date].filter(part=>typeof part==='string'&&part).join(', '),
      cover_id: cover ? Number(cover) : null, isbn };
    if (cache.size >= 500) cache.delete(cache.keys().next().value);
    cache.set(isbn, { value, expires: Date.now() + 3600000 });
    return value;
  };
}
