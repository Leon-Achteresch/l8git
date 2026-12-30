/** Read Git's --format=fuller output without mistaking its header for the subject. */
export function parseCommitInspectMetadata(header: string) {
  const lines = header.split(/\r?\n/);
  const hash = lines[0]?.match(/^commit ([0-9a-f]+)/)?.[1] ?? null;
  if (!hash)
    return {
      hash: null,
      author: null,
      email: null,
      date: null,
      subject: lines.find((line) => line.trim())?.trim() ?? "",
      body: "",
    };

  const messageLines: string[] = [];
  const start = lines.findIndex((line) => line.startsWith("    "));
  if (start !== -1) {
    for (const line of lines.slice(start)) {
      if (line && !line.startsWith("    ")) break;
      messageLines.push(line.startsWith("    ") ? line.slice(4) : "");
    }
  }
  const message = messageLines.join("\n").trim();
  const [subject = "", ...body] = message.split("\n");
  const author = lines
    .find((line) => line.startsWith("Author:"))
    ?.replace(/^Author:\s*/, "");
  return {
    hash,
    author: author?.replace(/\s*<[^>]*>$/, "") ?? null,
    email: author?.match(/<([^>]*)>$/)?.[1] ?? null,
    date:
      lines
        .find((line) => line.startsWith("AuthorDate:"))
        ?.replace(/^AuthorDate:\s*/, "") ?? null,
    subject,
    body: body.join("\n").trim(),
  };
}

export function rawCommitHeader(header: string) {
  const lines = header.split(/\r?\n/);
  const messageStart = lines.findIndex((line) => line.startsWith("    "));
  return (messageStart === -1 ? lines : lines.slice(0, messageStart)).join("\n").trim();
}
