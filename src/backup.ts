import { spawn } from "child_process";
import { S3Client, S3ClientConfig, PutObjectCommandInput } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { createReadStream, createWriteStream, unlink, statSync } from "fs";
import { rm } from "fs/promises";
import { pipeline } from "stream/promises";
import { createGzip } from "zlib";
import { filesize } from "filesize";
import path from "path";
import os from "os";

import { env } from "./env.js";
import { createMD5, splitArgs } from "./util.js";

// Object lock requires an integrity header on every PutObject and UploadPart. Upload splits
// large files into parts, so the MD5 has to be that of each request's body, not of the file.
// The SDK's default CRC32 is enough for AWS, but not all S3-compatible providers accept it.
const addContentMD5 = (client: S3Client) => {
  client.middlewareStack.add((next) => async (args) => {
    const { Body: body } = args.input as { Body?: unknown };

    // Upload buffers each part, so only requests without a body are skipped here
    if (!(body instanceof Uint8Array)) {
      return next(args);
    }

    return next({ ...args, input: { ...args.input, ContentMD5: createMD5(body) } });
  }, { step: "initialize", name: "addContentMD5" });
}

const uploadToS3 = async ({ name, path }: { name: string, path: string }) => {
  console.log("Uploading backup to S3...");

  const bucket = env.AWS_S3_BUCKET;

  const clientOptions: S3ClientConfig = {
    region: env.AWS_S3_REGION,
    forcePathStyle: env.AWS_S3_FORCE_PATH_STYLE
  }

  if (env.AWS_S3_ENDPOINT) {
    console.log(`Using custom endpoint: ${env.AWS_S3_ENDPOINT}`);

    clientOptions.endpoint = env.AWS_S3_ENDPOINT;
  }

  if (env.BUCKET_SUBFOLDER) {
    name = env.BUCKET_SUBFOLDER + "/" + name;
  }

  const params: PutObjectCommandInput = {
    Bucket: bucket,
    Key: name,
    Body: createReadStream(path),
  }

  const client = new S3Client(clientOptions);

  if (env.SUPPORT_OBJECT_LOCK) {
    addContentMD5(client);
  }

  await new Upload({
    client,
    params: params
  }).done();

  console.log("Backup uploaded to S3...");
}

const runPgDump = async (filePath: string) => {
  // Spawned without a shell: the connection string is passed through verbatim, and
  // pg_dump's own exit code is seen instead of that of the last command in a pipeline.
  const child = spawn(
    "pg_dump",
    [`--dbname=${env.BACKUP_DATABASE_URL}`, "--format=tar", ...splitArgs(env.BACKUP_OPTIONS)],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });

  let dumpedBytes = 0;
  child.stdout.on("data", (chunk) => { dumpedBytes += chunk.length; });

  const exited = new Promise<{ code: number | null, signal: NodeJS.Signals | null, spawnError?: Error }>((resolve) => {
    child.on("error", (spawnError) => resolve({ code: null, signal: null, spawnError }));
    child.on("close", (code, signal) => resolve({ code, signal }));
  });

  let writeError: unknown;
  try {
    await pipeline(child.stdout, createGzip(), createWriteStream(filePath));
  } catch (error) {
    writeError = error;
    child.kill();
  }

  const { code, signal, spawnError } = await exited;
  stderr = stderr.trimEnd();

  if (spawnError) {
    // only use the message: the error object also holds the arguments, including the connection string
    throw { error: `Failed to start pg_dump: ${spawnError.message}` };
  }
  if (writeError) {
    throw { error: writeError, stderr };
  }
  if (code !== 0) {
    throw { error: `pg_dump failed with ${signal ? `signal ${signal}` : `exit code ${code}`}`, stderr };
  }
  if (dumpedBytes === 0) {
    throw { error: "Backup archive file is empty; check for errors above", stderr };
  }

  return stderr;
}

const dumpToFile = async (filePath: string) => {
  console.log("Dumping DB to file...");

  let stderr: string;
  try {
    stderr = await runPgDump(filePath);
  } catch (error) {
    // don't leave a partial dump behind
    await rm(filePath, { force: true }).catch(() => {});
    throw error;
  }

  // not all text in stderr will be a critical error, print the error / warning
  if (stderr != "") {
    console.log({ stderr });
  }

  console.log("Backup archive file is valid");
  console.log("Backup filesize:", filesize(statSync(filePath).size));

  // if stderr contains text, let the user know that it was potently just a warning message
  if (stderr != "") {
    console.log(`Potential warnings detected; Please ensure the backup file "${path.basename(filePath)}" contains all needed data`);
  }

  console.log("DB dumped to file...");
}

const deleteFile = async (path: string) => {
  console.log("Deleting file...");
  await new Promise((resolve, reject) => {
    unlink(path, (err) => {
      reject({ error: err });
      return;
    });
    resolve(undefined);
  });
}

export const backup = async () => {
  console.log("Initiating DB backup...");

  const date = new Date().toISOString();
  const timestamp = date.replace(/[:.]+/g, '-');
  const filename = `${env.BACKUP_FILE_PREFIX}-${timestamp}.tar.gz`;
  const filepath = path.join(os.tmpdir(), filename);

  await dumpToFile(filepath);
  await uploadToS3({ name: filename, path: filepath });
  await deleteFile(filepath);

  console.log("DB backup complete...");
}
