/**
 * 首页：画框网格
 *
 * 两种模式：
 *   mine  —— 我的画作（默认入口）。只显示自己上传的作品，可上传、可改名。
 *   guest —— TA 的画作。通过分享链接 `?from=<作品id>` 进入，只读浏览作者的
 *            全部作品，隐藏上传按钮与改名入口。
 *
 * 为什么用 from=<作品id> 而不是直接带作者 openid：
 *   分享者在客户端拿不到自己的 openid，但作品记录里自带 _openid，
 *   云函数 getAlbum 读出那幅作品就能定位作者；
 *   数据库与存储均保持「仅创建者可读写」，好友只通过云函数拿到临时图片链接。
 */
const { PAGE_SIZE, TITLE_MAX } = require('../../config')
const {
  fetchArts,
  countArts,
  fetchSharedAlbum,
  getTempUrl,
  updateArtTitle,
  removeArt
} = require('../../utils/cloud')

const app = getApp()

Page({
  data: {
    mode: 'mine',        // mine | guest
    fromArtId: '',       // guest 模式的入口作品 id（云函数据此定位作者）

    list: [],
    page: 0,
    total: 0,
    hasMore: true,
    loading: false,
    loadError: '',       // guest 模式下打开失败的提示

    shareImageUrl: '',   // 分享封面（https 临时链接）

    // ---- 编辑名称弹窗 ----
    maxLen: TITLE_MAX,
    editing: false,
    editingId: '',
    editingTitle: '',
    savingTitle: false,

    // ---- 批量删除（仅本人模式） ----
    selecting: false,     // 是否处于多选管理模式
    selectedCount: 0,     // 当前已选数量
    allSelected: false,   // 是否已全选当前已加载的画作
    deleting: false       // 批量删除请求中，防止重复点击
  },

  onLoad(query) {
    const from = (query && query.from) || ''
    // 记录已处理过的进入参数，避免 onShow 重复触发访客模式
    this.enterFromSeen = from

    if (from) {
      // 从分享卡片进来：浏览别人的画册
      this.enterGuestAlbum(from)
    } else {
      // 正常进入：我的画作
      this.loadList(true)
    }
  },

  onShow() {
    // 情况一：小程序已在后台时，从分享卡片再次进入（热启动不会重跑 onLoad）
    const enterFrom = this.getEnterFrom()
    if (enterFrom && enterFrom !== this.enterFromSeen) {
      this.enterFromSeen = enterFrom
      app.globalData.listDirty = false
      this.enterGuestAlbum(enterFrom)
      return
    }

    // 情况二：上传成功 / 详情页删除或改名后会置 true，这里做一次静默刷新
    if (app.globalData.listDirty) {
      app.globalData.listDirty = false
      this.loadList(true)
    }
  },

  /** 读取本次进入场景的 from 参数（分享卡片带入的作品 id） */
  getEnterFrom() {
    try {
      const opts = wx.getEnterOptionsSync ? wx.getEnterOptionsSync() : null
      return (opts && opts.query && opts.query.from) || ''
    } catch (err) {
      return ''
    }
  },

  /** 下拉刷新 */
  onPullDownRefresh() {
    this.loadList(true).then(() => wx.stopPullDownRefresh())
  },

  /** 触底加载下一页 */
  onReachBottom() {
    if (this.data.loading || !this.data.hasMore) return
    this.loadList(false)
  },

  // ==================== 数据加载 ====================

  /**
   * 进入访客模式：通过云函数按入口作品定位作者，拉取其全部作品
   * @param {string} artId 分享链接里的作品 id
   */
  async enterGuestAlbum(artId) {
    this.setData({ mode: 'guest', fromArtId: artId, loadError: '' })
    wx.setNavigationBarTitle({ title: 'TA 的画作' })
    await this.loadList(true)
  },

  /**
   * 访客模式下切回自己的画册
   * （热启动时从别人分享卡片进来会覆盖当前页面，需要留一个回到自己的出口）
   */
  switchToMine() {
    wx.setNavigationBarTitle({ title: '我的画作' })
    this.setData({
      mode: 'mine',
      fromArtId: '',
      list: [],
      page: 0,
      total: 0,
      hasMore: true,
      loadError: '',
      shareImageUrl: ''
    })
    this.loadList(true)
  },

  /**
   * 拉取列表
   * @param {boolean} reset true = 从第一页重新加载（刷新场景）
   */
  async loadList(reset = false) {
    if (this.data.loading) return

    const page = reset ? 0 : this.data.page
    const isGuest = this.data.mode === 'guest'

    this.setData({ loading: true })

    try {
      let list
      let total
      let hasMore
      let coverUrl = ''

      if (isGuest) {
        // 访客模式：云函数以管理员权限取作者作品 + https 临时链接
        const res = await fetchSharedAlbum(this.data.fromArtId, page)
        list = res.list || []
        total = res.total || 0
        hasMore = !!res.hasMore
        coverUrl = res.coverUrl || ''
      } else {
        // 本人模式：直接查自己的作品；刷新时顺带取总数，加载更多沿用旧值
        const result = await Promise.all([
          fetchArts(page),
          reset ? countArts() : Promise.resolve(this.data.total)
        ])
        list = result[0]
        total = result[1]
        hasMore = list.length === PAGE_SIZE
      }

      this.setData({
        list: reset ? list : this.data.list.concat(list),
        page: page + 1,
        hasMore,
        total,
        loading: false,
        loadError: '',
        shareImageUrl: reset ? coverUrl : this.data.shareImageUrl
      })

      // 多选模式下加载了下一页：新加载的画作默认未选，同步计数与全选状态
      if (this.data.selecting) {
        const selectedCount = this.data.list.filter((item) => item._selected).length
        this.setData({
          selectedCount,
          allSelected: selectedCount === this.data.list.length && this.data.list.length > 0
        })
      }

      // 本人模式：用第一幅作品准备分享封面（分享回调必须同步返回）
      if (reset && !isGuest && list.length) {
        this.prepareShareCover(list[0].fileID)
      }
    } catch (err) {
      console.error('[index] 加载画作失败', err)
      this.setData({
        loading: false,
        loadError: isGuest ? '这个画册暂时打不开，可能作品已被删除，或云函数还没部署' : ''
      })
      wx.showToast({ title: '加载失败，请下拉重试', icon: 'none' })
    }
  },

  /** 预取分享封面链接 */
  async prepareShareCover(fileID) {
    const url = await getTempUrl(fileID)
    if (url) this.setData({ shareImageUrl: url })
  },

  // ==================== 跳转 ====================

  /** 去上传页（仅本人模式） */
  goUpload() {
    if (this.data.mode === 'guest') return
    wx.navigateTo({ url: '/pages/upload/upload' })
  },

  /** 去详情页：访客模式带上 readonly 标记；多选模式下改为勾选/取消 */
  goDetail(e) {
    if (this.data.selecting) {
      this.toggleSelect(e)
      return
    }

    const { id } = e.currentTarget.dataset
    if (!id) return

    const suffix = this.data.mode === 'guest' ? '&readonly=1' : ''
    wx.navigateTo({ url: `/pages/detail/detail?id=${id}${suffix}` })
  },

  /**
   * 点画框下方的文字区
   * 多选模式：勾选/取消；访客：进详情页（只读）；本人：改名
   * 注意 wxml 用的是 catchtap，不会触发外层画框的 goDetail
   */
  onCaptionTap(e) {
    if (this.data.selecting) {
      this.toggleSelect(e)
      return
    }
    if (this.data.mode === 'guest') {
      this.goDetail(e)
      return
    }
    this.openEditor(e)
  },

  // ==================== 批量删除（仅本人） ====================

  /** 进入多选管理模式 */
  enterSelectMode() {
    if (this.data.mode === 'guest' || this.data.list.length === 0) return
    this.setData({
      selecting: true,
      selectedCount: 0,
      allSelected: false,
      list: this.data.list.map((item) => ({ ...item, _selected: false }))
    })
  },

  /** 退出多选模式，清掉临时勾选状态 */
  exitSelectMode() {
    if (this.data.deleting) return
    this.setData({
      selecting: false,
      selectedCount: 0,
      allSelected: false,
      list: this.data.list.map(({ _selected, ...item }) => item)
    })
  },

  /** 勾选 / 取消勾选某一幅 */
  toggleSelect(e) {
    const { id } = e.currentTarget.dataset
    if (!id || this.data.deleting) return

    const list = this.data.list.map((item) => (
      item._id === id ? { ...item, _selected: !item._selected } : item
    ))
    const selectedCount = list.filter((item) => item._selected).length

    this.setData({ list, selectedCount, allSelected: selectedCount === list.length && list.length > 0 })
  },

  /** 全选 / 取消全选（针对当前已加载的画作） */
  toggleSelectAll() {
    if (this.data.deleting) return
    const selected = !this.data.allSelected
    const list = this.data.list.map((item) => ({ ...item, _selected: selected }))

    this.setData({
      list,
      selectedCount: selected ? list.length : 0,
      allSelected: selected
    })
  },

  /** 删除选中的画作：先二次确认，再串行逐条删除 */
  onDeleteSelected() {
    const { selecting, selectedCount, deleting } = this.data
    if (!selecting || deleting) return
    if (selectedCount === 0) {
      wx.showToast({ title: '请先选择作品', icon: 'none' })
      return
    }

    wx.showModal({
      title: '删除作品',
      content: `确定删除选中的 ${selectedCount} 幅作品吗？删除后无法恢复。`,
      confirmText: '删除',
      confirmColor: '#B08968',
      success: (res) => {
        if (res.confirm) this.doBatchDelete()
      }
    })
  },

  /**
   * 串行执行删除，避免并发过多被云存储限流。
   * 单条失败不中断其余；结束后重新拉取第一页，保证分页 skip 与云端数据一致。
   */
  async doBatchDelete() {
    const targets = this.data.list.filter((item) => item._selected)
    if (!targets.length) return

    this.setData({ deleting: true })
    let success = 0
    const failedIds = []

    for (let i = 0; i < targets.length; i++) {
      const item = targets[i]
      wx.showLoading({ title: `正在删除 ${i + 1}/${targets.length}`, mask: true })
      try {
        await removeArt(item._id, item.fileID)
        success++
      } catch (err) {
        failedIds.push(item._id)
        console.error('[index] 批量删除单条失败', item._id, err)
      }
    }

    wx.hideLoading()
    this.setData({ deleting: false })

    // 重载第一页：既刷新总数，也避免删除后分页 skip 错位漏掉后续作品
    await this.loadList(true)

    if (failedIds.length === 0) {
      this.exitSelectMode()
      wx.showToast({ title: `已删除 ${success} 幅`, icon: 'success', duration: 1200 })
    } else {
      // 有失败项时留在多选模式，失败的作品仍保持勾选，方便直接重试
      const list = this.data.list.map((item) => (
        failedIds.indexOf(item._id) >= 0 ? { ...item, _selected: true } : item
      ))
      const selectedCount = list.filter((item) => item._selected).length
      this.setData({ list, selectedCount, allSelected: false })
      wx.showToast({
        title: `成功 ${success} 幅，失败 ${failedIds.length} 幅`,
        icon: 'none',
        duration: 2000
      })
    }
  },

  // ==================== 分享 ====================

  /**
   * 转发给好友 / 群
   * 路径带上任意一幅作品 id，好友点开即进入"该作者的全部作品"只读模式
   */
  onShareAppMessage() {
    const { list, total, mode, fromArtId, shareImageUrl } = this.data
    const anchor = (list[0] && list[0]._id) || fromArtId || ''

    if (!anchor) {
      // 没有任何作品可当锚点时，只分享应用本身
      return {
        title: '画墙 · 个人画作展示',
        path: '/pages/index/index'
      }
    }

    return {
      title: mode === 'guest' ? `画墙 · ${total} 幅作品` : `我的画墙 · ${total} 幅作品`,
      path: `/pages/index/index?from=${anchor}`,
      imageUrl: shareImageUrl || undefined
    }
  },

  // ==================== 编辑作品名称（仅本人） ====================

  /** 打开编辑弹窗 */
  openEditor(e) {
    if (this.data.mode === 'guest') return

    const { id, title } = e.currentTarget.dataset
    if (!id) return
    this.setData({
      editing: true,
      editingId: id,
      editingTitle: title || ''
    })
  },

  /** 取消编辑 */
  closeEditor() {
    this.setData({ editing: false, editingId: '', editingTitle: '' })
  },

  /**
   * 保存新名称
   * 成功后只就地更新这一条，不做整页重载，避免列表滚动位置丢失
   */
  async onEditConfirm(e) {
    if (this.data.savingTitle) return

    const title = (e.detail.title || '').trim()
    const id = this.data.editingId
    if (!id || !title) return

    // 没改动就直接关掉，省一次请求
    if (title === this.data.editingTitle) {
      this.closeEditor()
      return
    }

    this.setData({ savingTitle: true })
    wx.showLoading({ title: '正在保存…', mask: true })

    try {
      await updateArtTitle(id, title)

      const list = this.data.list.map((item) => (
        item._id === id ? { ...item, title } : item
      ))

      wx.hideLoading()
      this.setData({ list, savingTitle: false })
      this.closeEditor()
      wx.showToast({ title: '已更新', icon: 'success', duration: 1000 })
    } catch (err) {
      wx.hideLoading()
      console.error('[index] 修改名称失败', err)
      this.setData({ savingTitle: false })
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    }
  }
})
