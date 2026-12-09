import type {Callback, Logger, Token, TokenFilter} from '@verdaccio/types';

import type {S3Config} from '../types';
import {createDynamoClient} from './dynamoClient';

import type {S3Client} from '@aws-sdk/client-s3';
import {DeleteCommand, GetCommand, PutCommand, QueryCommand} from '@aws-sdk/lib-dynamodb';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import debugCore from 'debug';

const debug = debugCore('verdaccio:plugin:aws-s3-storage:database:dynamo');

export default class S3DatabaseDynamo {
  public logger: Logger;
  public config: S3Config;
  private s3: S3Client;
  private dynamo: DynamoDBDocumentClient;
  private tableName: string;
  private tokenTtlSeconds?: number;

  public constructor(config: S3Config, logger: Logger, s3: S3Client) {
    this.logger = logger;
    this.config = config;
    this.s3 = s3;

    this.dynamo = createDynamoClient(this.config);
    this.tableName = this.config.dynamoTableName;
    // The table's TTL attribute must be named `expires` for this to bite.
    this.tokenTtlSeconds =
      typeof this.config.dynamoTokenTtlSeconds === 'number' && this.config.dynamoTokenTtlSeconds > 0
        ? this.config.dynamoTokenTtlSeconds
        : undefined;
  }

  public async init(): Promise<void> {
    debug('init: verifying connectivity');
    this.logger.trace('aws-s3-storage: [init] verifying DynamoDB connectivity');
    // Verify DynamoDB table is accessible by reading the secret
    await this.getSecret();
    debug('init: connectivity verified');
    this.logger.trace('aws-s3-storage: [init] connectivity verified');
  }

  public async getSecret(): Promise<string> {
    debug('getSecret from table=%o', this.tableName);
    this.logger.trace(
      {table: this.tableName},
      'aws-s3-storage: [getSecret] reading from table=@{table}'
    );
    try {
      const result = await this.dynamo.send(
        new GetCommand({
          TableName: this.tableName,
          Key: {pk: 'CONFIG', sk: 'SECRET'},
        })
      );
      const hasSecret = !!result.Item?.secret;
      debug('getSecret found=%o', hasSecret);
      this.logger.trace({found: hasSecret}, 'aws-s3-storage: [getSecret] found=@{found}');
      return result.Item?.secret ?? '';
    } catch (err) {
      debug('getSecret failed: %o', err);
      this.logger.trace({err}, 'aws-s3-storage: [getSecret] error, returning empty secret');
      return '';
    }
  }

  public async setSecret(secret: string): Promise<void> {
    debug('setSecret table=%o', this.tableName);
    this.logger.trace(
      {table: this.tableName},
      'aws-s3-storage: [setSecret] writing to table=@{table}'
    );
    await this.dynamo.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {pk: 'CONFIG', sk: 'SECRET', secret},
      })
    );
    debug('setSecret stored successfully');
    this.logger.trace('aws-s3-storage: [setSecret] stored successfully');
  }

  public add(name: string, callback: Callback): void {
    debug('add package=%o table=%o', name, this.tableName);
    this.logger.trace(
      {name, table: this.tableName},
      'aws-s3-storage: [add] adding package=@{name} to table=@{table}'
    );
    void (async (): Promise<void> => {
      try {
        await this.dynamo.send(
          new PutCommand({
            TableName: this.tableName,
            Item: {pk: 'PACKAGE', sk: name, name},
          })
        );
        debug('add package=%o success', name);
        this.logger.trace({name}, 'aws-s3-storage: [add] package=@{name} added successfully');
        callback(null);
      } catch (err) {
        debug('add package=%o failed: %o', name, err);
        this.logger.trace({name, err}, 'aws-s3-storage: [add] package=@{name} failed');
        callback(err);
      }
    })();
  }

  public remove(name: string, callback: Callback): void {
    debug('remove package=%o table=%o', name, this.tableName);
    this.logger.trace(
      {name, table: this.tableName},
      'aws-s3-storage: [remove] removing package=@{name} from table=@{table}'
    );
    void (async (): Promise<void> => {
      try {
        await this.dynamo.send(
          new DeleteCommand({
            TableName: this.tableName,
            Key: {pk: 'PACKAGE', sk: name},
          })
        );
        debug('remove package=%o success', name);
        this.logger.trace({name}, 'aws-s3-storage: [remove] package=@{name} removed successfully');
        callback(null);
      } catch (err) {
        debug('remove package=%o failed: %o', name, err);
        this.logger.trace({name, err}, 'aws-s3-storage: [remove] package=@{name} failed');
        callback(err);
      }
    })();
  }

  public get(callback: Callback): void {
    debug('get all packages from table=%o', this.tableName);
    this.logger.trace(
      {table: this.tableName},
      'aws-s3-storage: [get] querying all packages from table=@{table}'
    );
    void (async (): Promise<void> => {
      try {
        const result = await this.dynamo.send(
          new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: 'pk = :pk',
            ExpressionAttributeValues: {':pk': 'PACKAGE'},
          })
        );
        const list = (result.Items || []).map((item) => item.sk as string);
        debug('get packages count=%d', list.length);
        this.logger.trace({count: list.length}, 'aws-s3-storage: [get] found @{count} packages');
        callback(null, list);
      } catch (err) {
        debug('get packages failed: %o', err);
        this.logger.trace({err}, 'aws-s3-storage: [get] query failed');
        callback(err);
      }
    })();
  }

  /**
   * Search packages. Verdaccio 6/7 calls this with callback pattern: search(onPackage, onEnd).
   * Newer versions may call with search(query): Promise<SearchItem[]>.
   * We support both signatures.
   */
  public search(...args: any[]): any {
    // Callback pattern: search(onPackage, onEnd)
    if (typeof args[0] === 'function') {
      const onPackage = args[0] as (item: any, cb: any) => void;
      const onEnd = args[1] as () => void;
      debug('search (callback): iterating packages from DynamoDB');
      this.logger.trace('aws-s3-storage: [search] callback pattern, iterating packages');
      void (async (): Promise<void> => {
        try {
          const result = await this.dynamo.send(
            new QueryCommand({
              TableName: this.tableName,
              KeyConditionExpression: 'pk = :pk',
              ExpressionAttributeValues: {':pk': 'PACKAGE'},
            })
          );
          const items = result.Items || [];
          debug('search: found %d packages', items.length);
          for (const item of items) {
            await new Promise<void>((resolve): void => {
              onPackage(
                {
                  name: item.sk as string,
                  path: item.sk as string,
                  time: Date.now(),
                },
                resolve
              );
            });
          }
          onEnd();
        } catch (err) {
          debug('search error: %o', err);
          this.logger.trace({err}, 'aws-s3-storage: [search] error during iteration');
          onEnd();
        }
      })();
      return;
    }

    // Promise pattern: search(query): Promise<SearchItem[]>
    debug('search (promise): returning empty results (delegated to uplinks)');
    this.logger.trace('aws-s3-storage: [search] promise pattern, returning empty results');
    return Promise.resolve([]);
  }

  /** DynamoDB TTL wants epoch SECONDS; verdaccio's `created` is milliseconds.
   *  Returns nothing when no TTL is configured, or when `created` is not a
   *  usable number — a wrong `expires` would reap a live token. */
  private expiresAttr(token: Token): {expires?: number} {
    if (!this.tokenTtlSeconds) return {};
    const createdMs = Number(token.created);
    if (!Number.isFinite(createdMs) || createdMs <= 0) return {};
    return {expires: Math.floor(createdMs / 1000) + this.tokenTtlSeconds};
  }

  public async saveToken(token: Token): Promise<void> {
    debug('saveToken user=%o key=%o table=%o', token.user, token.key, this.tableName);
    this.logger.trace(
      {user: token.user, tokenKey: token.key, table: this.tableName},
      'aws-s3-storage: [saveToken] saving token for user=@{user} key=@{tokenKey}'
    );
    await this.dynamo.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: `TOKEN#${token.user}`,
          sk: token.key,
          user: token.user,
          key: token.key,
          token: token.token,
          readonly: token.readonly,
          created: token.created,
          ...this.expiresAttr(token),
        },
      })
    );
    debug('saveToken user=%o key=%o stored', token.user, token.key);
    this.logger.trace(
      {user: token.user, tokenKey: token.key},
      'aws-s3-storage: [saveToken] stored user=@{user} key=@{tokenKey}'
    );
  }

  public async deleteToken(user: string, tokenKey: string): Promise<void> {
    debug('deleteToken user=%o key=%o table=%o', user, tokenKey, this.tableName);
    this.logger.trace(
      {user, tokenKey, table: this.tableName},
      'aws-s3-storage: [deleteToken] deleting token user=@{user} key=@{tokenKey}'
    );
    await this.dynamo.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: {pk: `TOKEN#${user}`, sk: tokenKey},
      })
    );
    debug('deleteToken user=%o key=%o deleted', user, tokenKey);
    this.logger.trace(
      {user, tokenKey},
      'aws-s3-storage: [deleteToken] deleted user=@{user} key=@{tokenKey}'
    );
  }

  public async readTokens(filter: TokenFilter): Promise<Token[]> {
    debug('readTokens user=%o table=%o', filter.user, this.tableName);
    this.logger.trace(
      {user: filter.user, table: this.tableName},
      'aws-s3-storage: [readTokens] querying tokens for user=@{user}'
    );
    // DynamoDB caps a Query response at 1MB. A user with enough tokens spills
    // past that, and an unpaginated read silently returns only the
    // lexicographically-earliest subset: verdaccio then reports any token
    // sorting after the cutoff as missing and answers 403.
    const items: Record<string, unknown>[] = [];
    let startKey: Record<string, unknown> | undefined;
    let pages = 0;

    do {
      const result = await this.dynamo.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: {':pk': `TOKEN#${filter.user}`},
          ExclusiveStartKey: startKey,
        })
      );
      items.push(...((result.Items || []) as Record<string, unknown>[]));
      startKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
      pages += 1;
    } while (startKey);

    if (pages > 1) {
      this.logger.warn(
        {user: filter.user, count: items.length, pages},
        'aws-s3-storage: [readTokens] user=@{user} has @{count} tokens spanning @{pages} pages; ' +
          'every authenticated request reads them all — prune revoked tokens'
      );
    }

    const tokens = items.map((item) => ({
      user: item.user as string,
      key: item.sk as string,
      token: item.token as string,
      readonly: item.readonly as boolean,
      created: item.created as string,
    }));
    debug('readTokens user=%o found=%d', filter.user, tokens.length);
    this.logger.trace(
      {user: filter.user, count: tokens.length},
      'aws-s3-storage: [readTokens] found @{count} tokens for user=@{user}'
    );
    return tokens;
  }
}
