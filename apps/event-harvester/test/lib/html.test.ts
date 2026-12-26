import { describe, it, expect } from 'vitest';
import { htmlToText } from '../../src/lib/html.js';

describe('HTML Module', () => {
  describe('htmlToText', () => {
    it('should convert basic HTML to text', () => {
      const html = '<p>Hello <strong>world</strong>!</p>';
      expect(htmlToText(html)).toBe('Hello world!');
    });

    it('should handle line breaks and paragraphs', () => {
      const html = '<p>First paragraph</p><p>Second paragraph</p>';
      expect(htmlToText(html)).toBe('First paragraph\nSecond paragraph');
    });

    it('should handle br tags', () => {
      const html = 'Line 1<br>Line 2<br/>Line 3';
      expect(htmlToText(html)).toBe('Line 1\nLine 2\nLine 3');
    });

    it('should handle div tags as line breaks', () => {
      const html = '<div>First</div><div>Second</div>';
      expect(htmlToText(html)).toBe('First\nSecond');
    });

    it('should handle list items', () => {
      const html = '<ul><li>Item 1</li><li>Item 2</li></ul>';
      expect(htmlToText(html)).toBe('- Item 1\n- Item 2');
    });

    it('should decode HTML entities', () => {
      const html = 'Tom &amp; Jerry &lt;3 &quot;Hello&quot; &apos;World&apos;';
      expect(htmlToText(html)).toBe('Tom & Jerry <3 "Hello" \'World\'');
    });

    it('should decode numeric entities', () => {
      const html = 'Caf&#233; &amp; r&#233;sum&#233;'; // é is &#233;
      expect(htmlToText(html)).toBe('Café & résumé');
    });

    it('should decode hexadecimal entities', () => {
      const html = 'Greek: &#x3A9; &#x3C0;'; // Ω π
      expect(htmlToText(html)).toBe('Greek: Ω π');
    });

    // Trace: AC-1, AC-2 — one invalid reference must not interrupt decoding.
    it.each(['&#1114112;', '&#x110000;'])('preserves out-of-range reference %s', (reference) => {
      expect(htmlToText(`A ${reference} &#x10FFFF; &amp; &#66;`)).toBe(`A ${reference} \u{10FFFF} & B`);
    });

    it('should handle nbsp entity', () => {
      const html = 'Word&nbsp;with&nbsp;spaces';
      expect(htmlToText(html)).toBe('Word with spaces');
    });

    it('should remove script and style tags', () => {
      const html = '<p>Content</p><script>alert("bad");</script><style>body{color:red}</style><p>More content</p>';
      expect(htmlToText(html)).toBe('Content\nMore content');
    });

    it('should remove all HTML tags', () => {
      const html = '<html><head><title>Test</title></head><body><h1>Title</h1><p>Paragraph with <a href="#">link</a></p></body></html>';
      expect(htmlToText(html)).toBe('TestTitleParagraph with link');
    });

    it('should trim whitespace and remove empty lines', () => {
      const html = '<p>  First line  </p>\n\n<p>   </p><p>Second line</p>';
      expect(htmlToText(html)).toBe('First line\nSecond line');
    });

    it('should handle carriage returns', () => {
      const html = 'Line 1\r\nLine 2';
      expect(htmlToText(html)).toBe('Line 1\nLine 2');
    });

    it('should handle empty input', () => {
      expect(htmlToText('')).toBe('');
      expect(htmlToText(null as any)).toBe('');
      expect(htmlToText(undefined as any)).toBe('');
    });

    it('should handle complex real-world HTML', () => {
      const html = `
        <div class="content">
          <h2>공지사항 제목</h2>
          <p>안녕하세요. 다음과 같이 공지합니다.</p>
          <ul>
            <li>첫 번째 항목</li>
            <li>두 번째 항목 &amp; 설명</li>
          </ul>
          <p>문의사항이 있으시면 연락주세요.<br>감사합니다.</p>
        </div>
      `;
      const expected = '공지사항 제목\n안녕하세요. 다음과 같이 공지합니다.\n- 첫 번째 항목\n- 두 번째 항목 & 설명\n문의사항이 있으시면 연락주세요.\n감사합니다.';
      expect(htmlToText(html)).toBe(expected);
    });

    it('should preserve unknown entities', () => {
      const html = 'Text with &unknown; entity';
      expect(htmlToText(html)).toBe('Text with &unknown; entity');
    });

    it('should handle malformed entities', () => {
      const html = 'Text with &amp & &amp; malformed &; entities';
      expect(htmlToText(html)).toBe('Text with &amp & & malformed &; entities');
    });

    // Double-escaping prevention tests
    describe('double-escaping prevention', () => {
      it('should not double-decode &amp;lt; (should stay as &lt;, not become <)', () => {
        const html = '&amp;lt;';
        expect(htmlToText(html)).toBe('&lt;');
      });

      it('should not double-decode &amp;gt; (should stay as &gt;, not become >)', () => {
        const html = '&amp;gt;';
        expect(htmlToText(html)).toBe('&gt;');
      });

      it('should not double-decode &amp;amp; (should stay as &amp;, not become &)', () => {
        const html = '&amp;amp;';
        expect(htmlToText(html)).toBe('&amp;');
      });

      it('should handle mixed double-encoded entities', () => {
        const html = '&amp;lt;script&amp;gt;alert(&amp;quot;xss&amp;quot;)&amp;lt;/script&amp;gt;';
        expect(htmlToText(html)).toBe('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
      });

      it('should decode single level entities correctly', () => {
        const html = '&lt;div&gt; &amp; &quot;test&quot;';
        expect(htmlToText(html)).toBe('<div> & "test"');
      });

      it('should handle triple-encoded entities (only decode once)', () => {
        const html = '&amp;amp;lt;';
        expect(htmlToText(html)).toBe('&amp;lt;');
      });

      it('should handle real-world double-encoded content', () => {
        const html = '<p>Use &amp;lt;br&amp;gt; for line breaks</p>';
        expect(htmlToText(html)).toBe('Use &lt;br&gt; for line breaks');
      });
    });

    // Security tests for dangerous tag removal
    describe('dangerous tag removal (security)', () => {
      it('should handle script tags with spaces in closing tag', () => {
        const html = '<p>Before</p><script>alert("xss")</script ><p>After</p>';
        expect(htmlToText(html)).toBe('Before\nAfter');
      });

      it('should handle script tags with tabs and newlines in closing tag', () => {
        const html = '<p>Before</p><script>alert("xss")</script\t\n bar><p>After</p>';
        expect(htmlToText(html)).toBe('Before\nAfter');
      });

      it('should handle script tags with attributes in closing tag', () => {
        const html = '<p>Before</p><script>alert("xss")</script foo="bar"><p>After</p>';
        expect(htmlToText(html)).toBe('Before\nAfter');
      });

      it('should handle style tags with spaces in closing tag', () => {
        const html = '<p>Before</p><style>body{color:red}</style ><p>After</p>';
        expect(htmlToText(html)).toBe('Before\nAfter');
      });

      it('should handle mixed case script tags', () => {
        const html = '<p>Before</p><SCRIPT>alert("xss")</ScRiPt><p>After</p>';
        expect(htmlToText(html)).toBe('Before\nAfter');
      });

      it('should handle multiple script tags with various closing formats', () => {
        const html = '<script>bad1()</script><p>Text</p><script>bad2()</script ><p>More</p>';
        expect(htmlToText(html)).toBe('Text\nMore');
      });

      it('should handle nested-like script content', () => {
        // Note: Like real browsers, parser treats </script> inside string as closing tag
        // This is expected behavior - HTML parsers don't understand JavaScript context
        const html = '<p>Before</p><script>var x = "<script>nested</script>";</script><p>After</p>';
        expect(htmlToText(html)).toBe('Before\n";After');
      });

      it('should handle malformed script tag without closing tag', () => {
        const html = '<p>Before</p><script>alert("xss")';
        expect(htmlToText(html)).toBe('Before');
      });

      it('should handle malformed script tag without closing bracket', () => {
        // Malformed closing tag without > - parser continues processing
        const html = '<p>Before</p><script>alert("xss")</script<p>After</p>';
        expect(htmlToText(html)).toBe('Before\nAfter');
      });

      it('should handle script and style tags together', () => {
        const html = '<p>Text</p><script>bad()</script ><style>bad{}</style\t><p>More</p>';
        expect(htmlToText(html)).toBe('Text\nMore');
      });

      it('should handle script tags with attributes', () => {
        const html = '<p>Before</p><script type="text/javascript" src="evil.js">alert("xss")</script ><p>After</p>';
        expect(htmlToText(html)).toBe('Before\nAfter');
      });

      it('should handle nested/malformed tags (CodeQL case)', () => {
        // Tests for incomplete multi-character sanitization vulnerability
        // Iterative removal handles cases like <<div>text</div>>
        const html = '<p>Text</p><<div>nested</div>><p>More</p>';
        expect(htmlToText(html)).toBe('Text\nnested\nMore');
      });

      it('should handle self-closing malformed tags', () => {
        const html = '<p>Start</p><<img src="x"/><p>End</p>';
        expect(htmlToText(html)).toBe('Start\nEnd');
      });
    });
  });
});
