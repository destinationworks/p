import assert from "node:assert/strict";
import test from "node:test";
import { getQdrantAsset, QDRANT_VERSION } from "./indexing-qdrant-assets.js";

const SUPPORTED_TARGETS = [
	["darwin", "arm64", "aarch64-apple-darwin"],
	["darwin", "x64", "x86_64-apple-darwin"],
	["linux", "arm64", "aarch64-unknown-linux-musl"],
	["linux", "x64", "x86_64-unknown-linux-musl"],
];

test("pins a Qdrant release archive for every supported macOS and Linux target", () => {
	assert.match(QDRANT_VERSION, /^\d+\.\d+\.\d+$/);
	for (const [platform, architecture, triple] of SUPPORTED_TARGETS) {
		const asset = getQdrantAsset(platform, architecture);
		assert.ok(asset, `${platform}-${architecture} has no pinned asset`);
		assert.equal(asset.name, `qdrant-${triple}.tar.gz`);
	}
});

test("pins a complete lowercase SHA-256 digest for every Qdrant archive", () => {
	// A digest one character short can never match, so every fresh install on that target fails
	// with "Qdrant archive checksum mismatch" (linux-x64 shipped with 63 hex characters).
	const digests = SUPPORTED_TARGETS.map(([platform, architecture]) => getQdrantAsset(platform, architecture).sha256);
	for (const [index, [platform, architecture]] of SUPPORTED_TARGETS.entries()) {
		assert.match(digests[index], /^[0-9a-f]{64}$/, `${platform}-${architecture} sha256`);
	}
	assert.equal(new Set(digests).size, digests.length, "each archive needs its own digest");
});

test("has no Qdrant asset for unsupported targets", () => {
	assert.equal(getQdrantAsset("win32", "x64"), undefined);
	assert.equal(getQdrantAsset("linux", "ia32"), undefined);
});
