import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseRss } from "../../src/lib/rss.js";

const SAMPLE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>KNUE Notices</title>
    <item>
      <title><![CDATA[Sample Event]]></title>
      <link><![CDATA[https://www.knue.ac.kr/www/selectBbsNttView.do?key=809&bbsNo=28&nttNo=12345]]></link>
      <pubDate><![CDATA[2025-10-02]]></pubDate>
      <description><![CDATA[<p>설명 본문</p>]]></description>
      <filename1><![CDATA[test.pdf]]></filename1>
      <url1><![CDATA[https://example.com/test.pdf]]></url1>
      <preview1><![CDATA[https://www.knue.ac.kr/www/previewBbsFile.do?atchmnflNo=99999]]></preview1>
    </item>
  </channel>
</rss>`;

describe("parseRss", () => {
  it("parses basic item structure", () => {
    const result = parseRss(SAMPLE_RSS);
    expect(result).toHaveLength(1);
    const item = result[0];
    expect(item.id).toBe("12345");
    expect(item.attachment?.filename).toBe("test.pdf");
    expect(item.attachment?.preview).toContain("99999");
  });

  it("should extract nttNo from URL correctly", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[Test]]></title>
      <link><![CDATA[https://www.knue.ac.kr/www/selectBbsNttView.do?key=809&bbsNo=28&nttNo=99999]]></link>
      <pubDate><![CDATA[2025-10-02]]></pubDate>
      <description><![CDATA[Test]]></description>
    </item>
  </channel>
</rss>`;
    const result = parseRss(rss);
    expect(result[0].id).toBe("99999");
  });

  it("should handle missing nttNo in URL using base64url fallback", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[Test]]></title>
      <link><![CDATA[https://www.knue.ac.kr/www/selectBbsNttView.do?key=809&bbsNo=28]]></link>
      <pubDate><![CDATA[2025-10-02]]></pubDate>
      <description><![CDATA[Test]]></description>
    </item>
  </channel>
</rss>`;
    const result = parseRss(rss);
    // When nttNo is missing, falls back to base64url encoding of URL
    expect(result[0].id).toBeTruthy();
    expect(typeof result[0].id).toBe("string");
  });

  it("should handle multiple items", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[Item 1]]></title>
      <link><![CDATA[https://example.com?nttNo=111]]></link>
      <pubDate><![CDATA[2025-10-01]]></pubDate>
      <description><![CDATA[Desc 1]]></description>
    </item>
    <item>
      <title><![CDATA[Item 2]]></title>
      <link><![CDATA[https://example.com?nttNo=222]]></link>
      <pubDate><![CDATA[2025-10-02]]></pubDate>
      <description><![CDATA[Desc 2]]></description>
    </item>
  </channel>
</rss>`;
    const result = parseRss(rss);
    expect(result).toHaveLength(2);
    expect(result[0].id).toBe("111");
    expect(result[1].id).toBe("222");
  });

  it("rejects a feed missing its channel", () => {
    expect(() => parseRss("<rss/>")).toThrow("RSS");
  });

  it("should handle empty RSS", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Empty</title>
  </channel>
</rss>`;
    const result = parseRss(rss);
    expect(result).toHaveLength(0);
  });

  it("should parse attachment with all fields", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[Test]]></title>
      <link><![CDATA[https://example.com?nttNo=123]]></link>
      <pubDate><![CDATA[2025-10-02]]></pubDate>
      <description><![CDATA[Desc]]></description>
      <filename1><![CDATA[document.pdf]]></filename1>
      <url1><![CDATA[https://example.com/file.pdf]]></url1>
      <preview1><![CDATA[https://example.com/preview?id=456]]></preview1>
    </item>
  </channel>
</rss>`;
    const result = parseRss(rss);
    expect(result[0].attachment).toEqual({
      filename: "document.pdf",
      url: "https://example.com/file.pdf",
      preview: "https://example.com/preview?id=456",
    });
  });

  it("should handle item without attachment", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[Test]]></title>
      <link><![CDATA[https://example.com?nttNo=123]]></link>
      <pubDate><![CDATA[2025-10-02]]></pubDate>
      <description><![CDATA[Desc]]></description>
    </item>
  </channel>
</rss>`;
    const result = parseRss(rss);
    expect(result[0].attachment).toBeUndefined();
  });

  it("should handle partial attachment (only filename)", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[Test]]></title>
      <link><![CDATA[https://example.com?nttNo=123]]></link>
      <pubDate><![CDATA[2025-10-02]]></pubDate>
      <description><![CDATA[Desc]]></description>
      <filename1><![CDATA[file.txt]]></filename1>
    </item>
  </channel>
</rss>`;
    const result = parseRss(rss);
    expect(result[0].attachment?.filename).toBe("file.txt");
    // Empty string for missing url (not undefined)
    expect(result[0].attachment?.url).toBe("");
  });

  it("should handle CDATA sections correctly", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[Title with <html> & symbols]]></title>
      <link><![CDATA[https://example.com?nttNo=123]]></link>
      <pubDate><![CDATA[2025-10-02]]></pubDate>
      <description><![CDATA[<p>HTML <strong>content</strong> & entities</p>]]></description>
    </item>
  </channel>
</rss>`;
    const result = parseRss(rss);
    expect(result[0].title).toContain("<html>");
    expect(result[0].descriptionHtml).toContain("<strong>");
  });

  it("should handle missing description", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[Test]]></title>
      <link><![CDATA[https://example.com?nttNo=123]]></link>
      <pubDate><![CDATA[2025-10-02]]></pubDate>
    </item>
  </channel>
</rss>`;
    const result = parseRss(rss);
    expect(result[0].descriptionHtml).toBe("");
  });

  it("should handle empty pubDate", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[Test]]></title>
      <link><![CDATA[https://example.com?nttNo=123]]></link>
      <pubDate><![CDATA[]]></pubDate>
      <description><![CDATA[Desc]]></description>
    </item>
  </channel>
</rss>`;
    const result = parseRss(rss);
    expect(result[0].pubDate).toBe("");
  });

  describe("U+FFFD handling", () => {
    let warnSpy: ReturnType<typeof vi.spyOn>;
    let errorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    });

    it("should not emit xmldom warnings for U+FFFD in description", () => {
      // Simulate KNUE feeds: U+FFFD in CSS font-family inside description CDATA
      const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[행사 제목]]></title>
      <link><![CDATA[https://example.com?nttNo=1]]></link>
      <pubDate><![CDATA[2025-10-02]]></pubDate>
      <description><![CDATA[<p style="font-family:\uFFFD\uFFFD\uFFFD\uFFFD, NanumGothic">본문</p>]]></description>
    </item>
  </channel>
</rss>`;
      parseRss(rss);
      const xmldomWarnings = warnSpy.mock.calls.filter(
        ([msg]: [unknown]) => typeof msg === "string" && /Unicode replacement character/i.test(msg),
      );
      expect(xmldomWarnings).toHaveLength(0);
    });

    it("should strip U+FFFD from parsed text fields", () => {
      const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[제목\uFFFD\uFFFD]]></title>
      <link><![CDATA[https://example.com?nttNo=2]]></link>
      <pubDate><![CDATA[2025-10-02]]></pubDate>
      <description><![CDATA[본문\uFFFD내용]]></description>
    </item>
  </channel>
</rss>`;
      const result = parseRss(rss);
      expect(result[0].title).toBe("제목");
      expect(result[0].descriptionHtml).toBe("본문내용");
    });

    it("should preserve U+FFFD in link field (URLs must remain byte-faithful)", () => {
      const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[Test]]></title>
      <link><![CDATA[https://example.com/path\uFFFD?nttNo=3]]></link>
      <pubDate><![CDATA[2025-10-02]]></pubDate>
      <description><![CDATA[Desc]]></description>
    </item>
  </channel>
</rss>`;
      const result = parseRss(rss);
      expect(result[0].link).toBe("https://example.com/path\uFFFD?nttNo=3");
    });
  });

  describe("item link that is not a valid URL", () => {
    const item = (overrides: Record<string, string> = {}) => {
      const fields = { title: "행사", link: "not a url", pubDate: "2025-10-02", description: "본문", ...overrides };
      const xml = Object.entries(fields).map(([tag, text]) => `<${tag}><![CDATA[${text}]]></${tag}>`).join("");
      return `<item>${xml}</item>`;
    };
    const parseIds = (...items: string[]) =>
      parseRss(`<rss version="2.0"><channel>${items.join("")}</channel></rss>`).map(({ id }) => id);

    beforeEach(() => {
      vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each(["not a url", ""])("gives the same id on every parse for link %j", (link) => {
      const [first] = parseIds(item({ link }));
      expect(console.error).toHaveBeenCalledExactlyOnceWith("Failed to parse link for id — TypeError");
      expect(parseIds(item({ link }))).toEqual([first]);
      expect(first).toMatch(/^invalid-link-[0-9a-f]{64}$/);
    });

    it("gives items that differ in any field different ids", () => {
      const ids = parseIds(
        item(),
        item({ link: "another bad link" }),
        item({ title: "다른 행사" }),
        item({ pubDate: "2025-10-03" }),
        item({ description: "다른 본문" }),
        item({ department: "교무과" }),
        item({ filename1: "a.pdf" }),
      );
      expect(new Set(ids).size).toBe(7);
    });
  });

  it("should handle malformed XML gracefully", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[Test]]></title>
      <link><![CDATA[https://example.com?nttNo=123]]></link>
      <description><![CDATA[Desc]]></description>
    </item>
  </channel>
</rss>`;
    // Missing pubDate - should handle gracefully
    expect(() => parseRss(rss)).not.toThrow();
    const result = parseRss(rss);
    expect(result).toHaveLength(1);
  });
});
