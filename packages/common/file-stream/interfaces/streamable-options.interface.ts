/**
 * Options for `StreamableFile`
 *
 * @see [Streaming files](https://docs.nestjs.com/techniques/streaming-files)
 *
 * @publicApi
 */
export interface StreamableFileOptions {
  /**
   * The value that will be used for the `Content-Type` response header.
   * @default `"application/octet-stream"`
   */
  type?: string;
  /**
   * The value that will be used for the `Content-Disposition` response header.
   */
  disposition?: string | string[];
  /**
   * The value that will be used for the `Content-Length` response header.
   *
   * It must match the number of bytes the stream produces: the stream is sent
   * as it is, and a longer one runs past the end of the response. A
   * `fetch()` response body is already decompressed, so the upstream
   * `Content-Length` of a compressed response does not fit it.
   */
  length?: number;
}
