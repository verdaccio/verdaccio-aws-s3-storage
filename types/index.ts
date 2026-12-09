import type {Config} from '@verdaccio/types';

export interface S3Config extends Config {
  bucket: string;
  keyPrefix: string;
  endpoint?: string;
  region?: string;
  s3ForcePathStyle?: boolean;
  tarballACL?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  proxy?: string;
  dynamoTableName: string;
  dynamoEndpoint?: string;
  dynamoRegion?: string;
  /** Seconds after `created` at which a token row becomes eligible for
   *  DynamoDB TTL deletion. Unset = no `expires` attribute is written and
   *  rows live forever. Set it to the registry's
   *  `security.api.jwt.sign.expiresIn`, plus any grace you want. */
  dynamoTokenTtlSeconds?: number;
}
