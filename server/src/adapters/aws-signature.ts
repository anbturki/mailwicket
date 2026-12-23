import { createHash, createHmac } from "node:crypto";

const ALGORITHM = "AWS4-HMAC-SHA256";

export interface AwsCall {
  readonly method: "GET" | "POST";
  /** Without a query. */
  readonly url: URL;
  readonly body: string;
  readonly region: string;
  readonly service: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly at: Date;
}

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const hmac = (key: string | Buffer, text: string) =>
  createHmac("sha256", key).update(text).digest();

/** Signature Version 4 (docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html) over the host, the date and the body. */
export function awsHeadersOf(call: AwsCall): Record<string, string> {
  const { method, url, body, region, service } = call;
  const time = call.at.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = time.slice(0, 8);
  const signedHeaders = "content-type;host;x-amz-date";
  const contentType = "application/json";
  const canonical = [
    method,
    url.pathname,
    "",
    `content-type:${contentType}`,
    `host:${url.host}`,
    `x-amz-date:${time}`,
    "",
    signedHeaders,
    sha256(body),
  ].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = [ALGORITHM, time, scope, sha256(canonical)].join("\n");
  const key = [region, service, "aws4_request"].reduce<Buffer>(
    hmac,
    hmac(`AWS4${call.secretAccessKey}`, day),
  );
  const signature = hmac(key, toSign).toString("hex");
  return {
    "content-type": contentType,
    "x-amz-date": time,
    authorization: `${ALGORITHM} Credential=${call.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}
