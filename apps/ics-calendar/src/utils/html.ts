import type { DefaultTreeAdapterTypes } from "parse5";

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

/** 하위 노드를 문서 순서로 순회합니다. 깊게 중첩된 문서에서도 스택이 넘치지 않도록 재귀를 쓰지 않습니다. */
function* descendants(root: Node): Generator<Node> {
	const stack: Node[] = [root];
	for (let node = stack.pop(); node; node = stack.pop()) {
		if (node !== root) yield node;
		if ("childNodes" in node) {
			for (let i = node.childNodes.length - 1; i >= 0; i--) {
				stack.push(node.childNodes[i]);
			}
		}
	}
}

/** 태그 이름이 일치하는 하위 요소를 문서 순서로 반환합니다. */
export const findAll = (root: Node, tagName: string): Element[] =>
	[...descendants(root)].filter(
		(node): node is Element => "tagName" in node && node.tagName === tagName,
	);

export const hasClass = (element: Element, name: string): boolean =>
	element.attrs
		.find((attr) => attr.name === "class")
		?.value.split(/\s+/)
		.includes(name) ?? false;

/** 하위 텍스트 노드를 이어 붙입니다. */
export const textContent = (root: Node): string =>
	[...descendants(root)]
		.map((node) =>
			node.nodeName === "#text" && "value" in node ? node.value : "",
		)
		.join("");
