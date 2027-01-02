/**
 * 对话输入栏右侧（conversation.input.right）的「模型指纹测试」入口按钮。
 * 见 docs/requirements/270102-mf7x2a-model-fingerprint-test.md（产品决策 §4、方案 §1）。
 *
 * 渲染在宿主 React 树（host-react），纯原生 button + SVG，不引入 Astryx；按钮始终显示，不依赖 sessionId / 当前路由；
 * 面板通过 createPortal 挂到 document.body（由 ModelFingerprintPanel 负责），关闭时把焦点归还本按钮。
 * 旧宿主没有该 slot 时由 entry.tsx 的 registerSlot（slotCompat）安静跳过，不影响管理页与其它 slot。
 */
import * as HostReact from 'host-react';
import ModelFingerprintPanel, { FlaskIcon } from './ModelFingerprintPanel';
import { TOOLTIP_TEXT } from './modelFingerprint';

const h: any = HostReact.createElement;

export default function ModelFingerprintButton(_props: any) {
  const [open, setOpen] = HostReact.useState(false);
  const btnRef = HostReact.useRef(null as any);

  const close = HostReact.useCallback(() => {
    setOpen(false);
    // 关闭后焦点归还入口按钮（Escape / 点外部 / 关闭按钮都走这里）。面板卸载是同步的，按钮仍在 DOM 中。
    const el = btnRef.current;
    if (el && typeof el.focus === 'function') {
      try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (_) { /* ignore */ } }
    }
  }, []);

  const toggle = () => setOpen((v: boolean) => !v);

  return h(HostReact.Fragment, null, [
    h('button', {
      key: 'trigger',
      ref: btnRef,
      type: 'button',
      className: 'cuckoo-fp-trigger',
      'aria-label': '模型指纹测试',
      'aria-haspopup': 'dialog',
      'aria-expanded': open,
      title: TOOLTIP_TEXT,
      onClick: toggle,
    }, h(FlaskIcon)),
    open ? h(ModelFingerprintPanel, { key: 'panel', open, onClose: close, triggerRef: btnRef }) : null,
  ]);
}
