import { useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  $isParagraphNode,
  $isTextNode,
  $getNodeByKey,
  $getSelection,
  $isRangeSelection,
  $createParagraphNode,
  $insertNodes,
  KEY_ENTER_COMMAND,
  COMMAND_PRIORITY_HIGH,
  DecoratorNode,
  ParagraphNode,
  TextNode,
} from 'lexical';
import {
  addComposerChild$,
  addExportVisitor$,
  addImportVisitor$,
  addLexicalNode$,
  addMdastExtension$,
  addSyntaxExtension$,
  addToMarkdownExtension$,
  realmPlugin,
  activeEditor$,
  ButtonWithTooltip,
  useCellValue,
} from '@mdxeditor/editor';
import { math } from 'micromark-extension-math';
import { mathFromMarkdown, mathToMarkdown } from 'mdast-util-math';

function LatexEditor({ node, parentEditor }) {
  const [editing, setEditing] = useState(() => !node.getValue());
  const inputRef = useRef(null);
  const value = node.getValue();
  const display = node.isDisplay();
  // Render once per source change. Keep invalid source editable and show the
  // actual KaTeX error instead of silently painting a red equation.
  const rendered = useMemo(() => {
    try {
      return { html: katex.renderToString(value, { displayMode: display, throwOnError: true, strict: false, trust: false }), error: '' };
    } catch (error) {
      return { html: '', error: error.message.replace(/^KaTeX parse error: /, '') };
    }
  }, [value, display]);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  if (editing) {
    const Input = display ? 'textarea' : 'input';
    return (
      <span className={`latex-live-source ${display ? 'latex-live-source-display' : ''}`}>
        <span aria-hidden="true">{display ? '$$' : '$'}</span>
        <Input
          ref={inputRef}
          className="readxiv-focus-delegated"
          value={value}
          rows={display ? Math.min(12, Math.max(4, value.split('\n').length + 1)) : undefined}
          aria-label={display ? 'Edit display equation' : 'Edit inline equation'}
          onChange={(event) => {
            const nextValue = event.target.value;
            const closingFence = display && /\n\$\$\s*$/.test(nextValue);
            parentEditor.update(() => {
              const currentNode = $getNodeByKey(node.getKey());
              currentNode?.setValue(closingFence ? nextValue.replace(/\n\$\$\s*$/, '') : nextValue);
              if (closingFence && currentNode) {
                const next = currentNode.getNextSibling() || currentNode.insertAfter($createParagraphNode());
                next.selectStart();
              }
            });
            if (closingFence) { setEditing(false); requestAnimationFrame(() => parentEditor.focus()); }
          }}
          onBlur={() => setEditing(false)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Escape' || (event.key === 'Enter' && (!display || event.ctrlKey || event.metaKey))) {
              event.preventDefault();
              setEditing(false);
            }
          }}
        />
        <span aria-hidden="true">{display ? '$$' : '$'}</span>
        <span className="latex-edit-preview" aria-label="Equation preview">
          {rendered.error ? <span className="latex-error" role="status">{rendered.error}</span>
            : <span dangerouslySetInnerHTML={{ __html: rendered.html }} />}
        </span>
        {display && <span className="latex-edit-hint">Write multiple lines. Close with $$ on a new line, or Ctrl/⌘+Enter.</span>}
      </span>
    );
  }

  return (
    <span
      className={`latex-live ${display ? 'latex-live-display' : 'latex-live-inline'}`}
      role="button"
      tabIndex={0}
      title="Click to edit equation"
      onClick={() => setEditing(true)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          setEditing(true);
        }
      }}
    >
      {rendered.error ? <span className="latex-error">{value} — {rendered.error}</span>
        : <span dangerouslySetInnerHTML={{ __html: rendered.html }} />}
    </span>
  );
}

class LatexNode extends DecoratorNode {
  constructor(value, display = false, key) {
    super(key);
    this.__value = value;
    this.__display = display;
  }

  static getType() {
    return 'readxiv-latex';
  }

  static clone(node) {
    return new LatexNode(node.__value, node.__display, node.__key);
  }

  static importJSON(serializedNode) {
    return new LatexNode(serializedNode.value, serializedNode.display);
  }

  exportJSON() {
    return {
      type: 'readxiv-latex',
      version: 1,
      value: this.__value,
      display: this.__display,
    };
  }

  createDOM() {
    return document.createElement(this.__display ? 'div' : 'span');
  }

  updateDOM(previousNode) {
    return previousNode.__display !== this.__display;
  }

  decorate(parentEditor) {
    return <LatexEditor node={this} parentEditor={parentEditor} />;
  }

  isInline() {
    return !this.__display;
  }

  getValue() {
    return this.__value;
  }

  isDisplay() {
    return this.__display;
  }

  setValue(value) {
    this.getWritable().__value = value;
  }
}

function $createLatexNode(value, display = false) {
  return new LatexNode(value, display);
}

function $isLatexNode(node) {
  return node instanceof LatexNode;
}

// The toolbar inserts real math nodes so users can start without remembering
// Markdown delimiters. Both forms export through the same math visitors.
export function InsertEquation({ display = false }) {
  const editor = useCellValue(activeEditor$);
  const label = display ? 'Insert display equation' : 'Insert inline equation';
  return <ButtonWithTooltip className="notes-equation-button" aria-label={label}
    onMouseDown={(event) => event.preventDefault()}
    onClick={() => editor?.update(() => $insertNodes([$createLatexNode('', display)]))}
    title={label}>
    <span aria-hidden="true">{display ? '$$' : '$'}</span>
  </ButtonWithTooltip>;
}

function LiveLatexTransform() {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    // Like Obsidian, $$ followed by Enter on an otherwise empty line starts a
    // display block. Its source textarea accepts real line breaks until closed.
    const unregisterEnter = editor.registerCommand(KEY_ENTER_COMMAND, (event) => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false;
      const anchor = selection.anchor.getNode();
      const paragraph = $isParagraphNode(anchor) ? anchor : anchor.getParent();
      if (!$isParagraphNode(paragraph) || paragraph.getTextContent().trim() !== '$$'
        || paragraph.getChildren().some((child) => !$isTextNode(child) || child.hasFormat('code'))) return false;
      event?.preventDefault();
      const mathNode = $createLatexNode('', true);
      paragraph.replace(mathNode);
      const followingParagraph = mathNode.getNextSibling() || mathNode.insertAfter($createParagraphNode());
      followingParagraph.selectStart();
      return true;
    }, COMMAND_PRIORITY_HIGH);
    // A multiline $$ block is represented by text and line breaks while typing.
    // Convert only a whole plain paragraph, never code or other rich content.
    const unregisterParagraph = editor.registerNodeTransform(ParagraphNode, (paragraph) => {
      if (!paragraph.getChildren().every((child) => (child.getType() === 'linebreak') || ($isTextNode(child) && !child.hasFormat('code')))) return;
      const match = /^\s*\$\$\s*\n([\s\S]+?)\n\$\$\s*$/.exec(paragraph.getTextContent());
      if (match) paragraph.replace($createLatexNode(match[1].trim(), true));
    });
    const unregisterText = editor.registerNodeTransform(TextNode, (node) => {
      if (!$isTextNode(node) || node.hasFormat('code') || !$isParagraphNode(node.getParent())) return;
      const value = node.getTextContent();
      const displayMatch = value.match(/^\s*\$\$([^\n]+)\$\$\s*$/);

      if (displayMatch) {
        const parent = node.getParent();
        if (parent.getChildrenSize() === 1) parent.replace($createLatexNode(displayMatch[1].trim(), true));
        return;
      }

      const inlineMatch = /(^|[^\\$])\$(?!\$)([^$\n]+)\$(?!\$)/.exec(value);
      if (!inlineMatch) return;

      const start = inlineMatch.index + inlineMatch[1].length;
      const end = start + inlineMatch[0].length - inlineMatch[1].length;
      const parts = node.splitText(start, end);
      const matchedNode = start === 0 ? parts[0] : parts[1];
      matchedNode.replace($createLatexNode(inlineMatch[2].trim(), false));
    });
    return () => { unregisterEnter(); unregisterParagraph(); unregisterText(); };
  }, [editor]);

  return null;
}

const MdastMathVisitor = {
  testNode: (node) => node.type === 'math' || node.type === 'inlineMath',
  visitNode({ mdastNode, actions }) {
    actions.addAndStepInto($createLatexNode(mdastNode.value, mdastNode.type === 'math'));
  },
};

const LexicalMathVisitor = {
  testLexicalNode: $isLatexNode,
  visitLexicalNode({ lexicalNode, actions }) {
    actions.addAndStepInto(lexicalNode.isDisplay() ? 'math' : 'inlineMath', {
      value: lexicalNode.getValue(),
    });
  },
};

export const latexEditorPlugin = realmPlugin({
  init(realm) {
    realm.pubIn({
      [addSyntaxExtension$]: math(),
      [addMdastExtension$]: mathFromMarkdown(),
      [addToMarkdownExtension$]: mathToMarkdown(),
      [addImportVisitor$]: MdastMathVisitor,
      [addLexicalNode$]: LatexNode,
      [addExportVisitor$]: LexicalMathVisitor,
      [addComposerChild$]: LiveLatexTransform,
    });
  },
});
