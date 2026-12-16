"use strict";

function namedError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

class FakeFileHandle {
  constructor(name, parent) {
    this.kind = "file";
    this.name = name;
    this.parent = parent;
    this.content = null;
    this.failWrite = false;
    this.failClose = false;
    this.aborted = false;
  }

  async createWritable() {
    const file = this;
    const chunks = [];
    let closed = false;
    let aborted = false;
    file.aborted = false;
    return {
      async write(chunk) {
        if (closed || aborted) throw new Error("writable 已结束");
        if (file.failWrite) throw new Error("模拟写入失败");
        chunks.push(chunk);
      },
      async close() {
        if (file.failClose) throw new Error("模拟关闭失败");
        if (closed || aborted) throw new Error("writable 已结束");
        if (chunks.every((chunk) => typeof chunk === "string")) {
          file.content = chunks.join("");
        } else {
          const buffers = chunks.map((chunk) => Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          file.content = Buffer.concat(buffers);
        }
        closed = true;
      },
      async abort() {
        aborted = true;
        file.aborted = true;
      },
    };
  }
}

class FakeDirectoryHandle {
  constructor(name = "root", parent = null, hooks = null) {
    this.kind = "directory";
    this.name = name;
    this.parent = parent;
    this.hooks = hooks || (parent ? parent.hooks : {});
    this.files = new Map();
    this.directories = new Map();
  }

  snapshot() {
    return {
      files: Object.fromEntries(Array.from(this.files, ([name, handle]) => [name, handle.content])),
      directories: Object.fromEntries(Array.from(this.directories, ([name, handle]) => [name, handle.snapshot()])),
    };
  }

  async queryPermission() {
    return "granted";
  }

  async getDirectoryHandle(name, options = {}) {
    const { create = false } = options;
    if (this.files.has(name)) throw namedError("TypeMismatchError", `“${name}”是文件，不是文件夹`);
    if (this.directories.has(name)) {
      const directory = this.directories.get(name);
      this.hooks.onGetDirectory?.(this, directory);
      return directory;
    }
    if (!create) throw namedError("NotFoundError", `文件夹“${name}”不存在`);
    this.hooks.onGetDirectory?.(this, null, name);
    if (this.hooks.failDirectoryCreate) throw this.hooks.failDirectoryCreate(this, name);
    const directory = new FakeDirectoryHandle(name, this, this.hooks);
    this.directories.set(name, directory);
    this.hooks.afterDirectoryCreate?.(this, directory);
    return directory;
  }

  async getFileHandle(name, options = {}) {
    const { create = false } = options;
    if (this.directories.has(name)) throw namedError("TypeMismatchError", `“${name}”是文件夹，不是文件`);
    let file = this.files.get(name);
    if (!file) {
      if (!create) throw namedError("NotFoundError", `文件“${name}”不存在`);
      file = new FakeFileHandle(name, this);
      this.files.set(name, file);
    }
    this.hooks.onGetFile?.(this, file);
    return file;
  }

  async removeEntry(name, options = {}) {
    const { recursive = false } = options;
    if (this.hooks.failRemove?.(this, name, recursive)) throw new Error(`模拟删除失败：${name}`);
    if (this.files.delete(name)) return;
    const directory = this.directories.get(name);
    if (!directory) throw namedError("NotFoundError", `“${name}”不存在`);
    if (!recursive && (directory.files.size || directory.directories.size)) {
      throw namedError("InvalidModificationError", `文件夹“${name}”非空`);
    }
    this.directories.delete(name);
  }
}

module.exports = { FakeDirectoryHandle, FakeFileHandle, namedError };
