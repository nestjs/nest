import type { ServerResponse } from 'http';

const CONTENT_HEADERS = [
  'Content-Type',
  'Content-Length',
  'Content-Disposition',
  'Content-Encoding',
  'Content-Language',
  'Content-Range',
];

export function removeContentHeaders(response: ServerResponse) {
  CONTENT_HEADERS.forEach(name => response.removeHeader(name));
}
