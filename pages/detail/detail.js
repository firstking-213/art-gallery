/**
 * 详情页：大图查看 / 修改名称 / 保存到相册 / 删除作品
 * readonly=1 表示访客浏览（从分享链接进来），隐藏编辑与删除。
 * 注意：UI 隐藏只是体验层面，真正的写防护在数据库安全规则（write 仅创建者）。
 */
const { TITLE_MAX } = require('../../config')
const { getArt, getSharedArt, removeArt, updateArtTitle, getTempUrl } = require('../../utils/cloud')
const { formatDateTime } = require('../../utils/format')

const app = getApp()

Page({
  data: {
    id: '',
    art: null,
    createdAtText: '',
    loading: true,
    deleting: false,
    readonly: false,     // 访客模式：只读
    shareImageUrl: '',   // 分享封面（https 临时链接）

    // ---- 编辑名称弹窗 ----
    maxLen: TITLE_MAX,
    editing: false,
    savingTitle: false
  },

  onLoad(query) {
    const id = query.id || ''
    if (!id) {
      wx.showToast({ title: '缺少作品 ID', icon: 'none' })
      return
    }
    this.setData({
      id,
      readonly: query.readonly === '1'
    })
    this.loadArt()
  },

  async loadArt() {
    try {
      // 访客走云函数拿临时链接；本人直接读数据库
      const art = this.data.readonly
        ? await getSharedArt(this.data.id)
        : await getArt(this.data.id)

      this.setData({
        art,
        createdAtText: formatDateTime(art.createdAt),
        loading: false,
        // 访客模式的封面链接云函数已一并返回，分享回调必须同步返回
        shareImageUrl: this.data.readonly ? (art.tempUrl || '') : ''
      })
      wx.setNavigationBarTitle({ title: art.title || '作品详情' })
      if (!this.data.readonly) {
        this.prepareShareCover(art.fileID)
      }
    } catch (err) {
      console.error('[detail] 读取作品失败', err)
      this.setData({ loading: false })
      wx.showToast({ title: '作品不存在或已删除', icon: 'none' })
    }
  },

  async prepareShareCover(fileID) {
    const url = await getTempUrl(fileID)
    if (url) this.setData({ shareImageUrl: url })
  },

  /**
   * 分享：指向"这幅作品所在的整个画册"，好友点开能看到作者全部作品
   */
  onShareAppMessage() {
    const { art, shareImageUrl } = this.data
    if (!art) {
      return { title: '画墙 · 个人画作展示', path: '/pages/index/index' }
    }
    return {
      title: `${art.title} · 画墙`,
      path: `/pages/index/index?from=${art._id}`,
      imageUrl: shareImageUrl || undefined
    }
  },

  /** 点击大图全屏预览 */
  previewImage() {
    const { art, readonly } = this.data
    const url = readonly ? (art && art.tempUrl) : (art && art.fileID)
    if (!url) return
    wx.previewImage({ current: url, urls: [url] })
  },

  /** 保存到手机相册 */
  async saveToAlbum() {
    const { art, readonly } = this.data
    if (!art || !art.fileID) return

    wx.showLoading({ title: '正在保存…', mask: true })
    try {
      let tempFilePath
      if (readonly) {
        // 访客无法直接读 cloud:// 文件，改从云函数给的临时 https 链接下载
        if (!art.tempUrl) throw new Error('图片链接已过期，请重新进入')
        const res = await wx.downloadFile({ url: art.tempUrl })
        tempFilePath = res.tempFilePath
      } else {
        // 云文件不能直接存相册，先下载成本地临时文件
        const res = await wx.cloud.downloadFile({ fileID: art.fileID })
        tempFilePath = res.tempFilePath
      }
      await wx.saveImageToPhotosAlbum({ filePath: tempFilePath })
      wx.hideLoading()
      wx.showToast({ title: '已保存到相册', icon: 'success' })
    } catch (err) {
      wx.hideLoading()
      console.error('[detail] 保存到相册失败', err)

      // 用户拒绝过相册权限：引导去设置页打开
      const msg = (err && err.errMsg) || ''
      if (msg.indexOf('auth deny') > -1 || msg.indexOf('authorize') > -1) {
        wx.showModal({
          title: '需要相册权限',
          content: '请在设置中允许访问相册后再试',
          confirmText: '去设置',
          success: (r) => {
            if (r.confirm) wx.openSetting()
          }
        })
        return
      }
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    }
  },

  /** 删除作品（二次确认，记录和云文件一起删） */
  onDelete() {
    const { art, deleting, readonly } = this.data
    if (!art || deleting || readonly) return

    wx.showModal({
      title: '删除作品',
      content: `确定删除《${art.title}》吗？删除后不可恢复。`,
      confirmText: '删除',
      confirmColor: '#C0553F',
      success: async (r) => {
        if (!r.confirm) return

        this.setData({ deleting: true })
        wx.showLoading({ title: '正在删除…', mask: true })
        try {
          await removeArt(art._id, art.fileID)
          wx.hideLoading()
          app.globalData.listDirty = true
          wx.showToast({ title: '已删除', icon: 'success', duration: 1000 })
          setTimeout(() => wx.navigateBack(), 1000)
        } catch (err) {
          wx.hideLoading()
          console.error('[detail] 删除失败', err)
          this.setData({ deleting: false })
          wx.showToast({ title: '删除失败，请重试', icon: 'none' })
        }
      }
    })
  },

  // ==================== 修改作品名称（详情页入口） ====================

  /** 打开编辑弹窗 */
  openEditor() {
    if (this.data.readonly || !this.data.art) return
    this.setData({ editing: true })
  },

  /** 取消编辑 */
  closeEditor() {
    this.setData({ editing: false })
  },

  /**
   * 保存新名称
   * 成功后同步更新本页标题与导航栏，并标记首页需要刷新
   */
  async onEditConfirm(e) {
    if (this.data.savingTitle) return

    const { art } = this.data
    const title = (e.detail.title || '').trim()
    if (!art || !title) return

    if (title === art.title) {
      this.closeEditor()
      return
    }

    this.setData({ savingTitle: true })
    wx.showLoading({ title: '正在保存…', mask: true })

    try {
      await updateArtTitle(art._id, title)

      wx.hideLoading()
      this.setData({
        'art.title': title,
        savingTitle: false,
        editing: false
      })
      wx.setNavigationBarTitle({ title })
      // 返回首页时触发静默刷新，保证列表里的名字同步
      app.globalData.listDirty = true
      wx.showToast({ title: '已更新', icon: 'success', duration: 1000 })
    } catch (err) {
      wx.hideLoading()
      console.error('[detail] 修改名称失败', err)
      this.setData({ savingTitle: false })
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    }
  }
})
