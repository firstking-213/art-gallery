/**
 * 作品名称编辑弹窗（自定义组件）
 * 首页画框下方文字区、详情页「编辑」按钮，两处共用这一个弹窗，
 * 保证交互与视觉一致。
 *
 * 用法：
 *   <art-title-editor
 *     visible="{{editing}}"
 *     value="{{editingTitle}}"
 *     maxlength="{{maxLen}}"
 *     bind:confirm="onEditConfirm"
 *     bind:cancel="onEditCancel" />
 *
 * 事件：
 *   confirm  detail: { title }  title 已 trim，且保证非空
 *   cancel   无参数
 */
Component({
  properties: {
    /** 是否显示 */
    visible: { type: Boolean, value: false },
    /** 传入的初始名称 */
    value: { type: String, value: '' },
    /** 名称最大字数 */
    maxlength: { type: Number, value: 30 }
  },

  data: {
    draft: '' // 编辑中的临时值，取消时不回写到父页面
  },

  // 同时监听 visible 与 value：打开弹窗时把最新名称灌进 draft
  observers: {
    'visible, value': function (visible, value) {
      if (visible) {
        this.setData({ draft: value || '' })
      }
    }
  },

  methods: {
    /** 输入 */
    onInput(e) {
      this.setData({ draft: e.detail.value })
    },

    /** 取消：丢弃修改 */
    onCancel() {
      this.triggerEvent('cancel')
    },

    /** 保存：trim 后校验非空，再抛给父页面去写库 */
    onConfirm() {
      const title = (this.data.draft || '').trim()
      if (!title) {
        wx.showToast({ title: '名称不能为空', icon: 'none' })
        return
      }
      this.triggerEvent('confirm', { title })
    },

    /** 阻止事件穿透（点面板内部不关闭） */
    noop() {}
  }
})
