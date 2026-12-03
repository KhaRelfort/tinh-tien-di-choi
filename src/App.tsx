import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  ArrowRight, ArrowUpRight, Check, ChevronDown, ChevronLeft, ChevronRight,
  Camera, CircleHelp, Cloud, CloudOff, Copy, Crown, DollarSign, Download, Film, Filter, History, Info, LogOut, Pencil, Plane, Printer, UserRound,
  Plus, ReceiptText, RefreshCw, Share2, ShoppingCart, Sparkles, Utensils, UserRoundPlus, LockKeyhole,
  Wallet, X, LogIn, UserPlus,
} from 'lucide-react'
import { toCanvas } from 'html-to-image'
import JSZip from 'jszip'
import {
  equalSplits, getBalances, getMemberDebtBreakdown, getUnpaidTotal, makeDemoLedger, makeId, memberColor, money, normalizeLedger,
  markClosedPeriodsSettled, suggestSettlements, today, type Expense, type Ledger, type LedgerListItem, type Member, type Operation, type PeriodGuest, type Settlement, type SettlementPeriod,
} from './domain'
import { clearQueue, queueOperation, readLedger, readQueue, removeOperation, replaceOperation, writeLedger } from './lib/localStore'
import {
  fetchCloudLedger, fetchMonthlyExpenseTotals, fetchUserLedgers, initializeCloudLedger, isCloudConfigured, regenerateShareCode, signIn, signOut, signUp, supabase, syncOperation,
} from './lib/supabase'
import { QR_PAYMENT_DATA_URL } from './qrData'

// Preserve the existing Thương account as an editable default for ledgers created before member payment details existed.
function getMemberPaymentInfo(member: Member): Member {
  const hasPaymentInfo = Boolean(member.bankName?.trim() || member.accountHolder?.trim() || member.accountNumber?.trim() || member.paymentQrDataUrl)
  if (member.paymentInfoConfigured || hasPaymentInfo || member.name.trim().toLocaleLowerCase('vi-VN') !== 'thương') return member
  return {
    ...member,
    bankName: 'TECHCOMBANK',
    accountHolder: 'LE THI LY THUONG',
    accountNumber: '1903 8123 1750 16',
    paymentQrDataUrl: QR_PAYMENT_DATA_URL,
  }
}


// NOTE(VI): Lý do: Icon xe máy tối giản theo chuẩn phong cách nét vẽ 24x24 của Lucide
function Motorbike({ size = 17, ...props }: { size?: number } & React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <circle cx="5" cy="16" r="3" />
      <circle cx="19" cy="16" r="3" />
      <path d="M7.5 14h5l4-4h-4" />
      <path d="M10 14l1.5-4.5" />
      <path d="M19 16l-3-8h-2" />
      <path d="M17.5 5h-1.5" />
    </svg>
  )
}

// NOTE(VI): Lý do: Bỏ danh mục 'Di chuyển' và 'Mua sắm' theo yêu cầu người dùng
// Trước: ['Ăn uống', 'Dịch vụ và giải trí', 'Di chuyển', 'Mua sắm', 'Du lịch', 'Khác']
// Sau: ['Ăn uống', 'Dịch vụ và giải trí', 'Du lịch', 'Khác']
// Test: Mở form thêm khoản chi và dropdown bộ lọc -> Chỉ còn 4 danh mục: Ăn uống, Dịch vụ và giải trí, Du lịch, Khác
const categories = ['Ăn uống', 'Dịch vụ và giải trí', 'Du lịch', 'Khác']
const categoryIcon = (category: string) => {
  switch (category) {
    case 'Ăn uống':
      return Utensils
    case 'Dịch vụ và giải trí':
    case 'Giải trí và dịch vụ':
    case 'Vé tham quan':
      return Film
    case 'Di chuyển':
      return Motorbike
    case 'Mua sắm':
      return ShoppingCart
    case 'Du lịch':
    case 'Lưu trú':
      return Plane
    case 'Khác':
    default:
      return DollarSign
  }
}
const formatDate = (date: string) => new Intl.DateTimeFormat('vi-VN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(`${date}T12:00:00`))
const sumExpenseMonths = (expenses: Expense[]) => expenses.reduce<Record<string, number>>((totals, expense) => {
  const month = expense.date.slice(0, 7)
  totals[month] = (totals[month] ?? 0) + expense.amount
  return totals
}, {})

function compressImageFile(file: File, maxSize = 128): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reject
    reader.onload = () => {
      const img = new Image()
      img.onerror = reject
      img.onload = () => {
        const canvas = document.createElement('canvas')
        const minSide = Math.min(img.width, img.height)
        const sx = (img.width - minSide) / 2
        const sy = (img.height - minSide) / 2
        canvas.width = maxSize
        canvas.height = maxSize
        const ctx = canvas.getContext('2d')
        if (!ctx) { resolve(reader.result as string); return }
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, maxSize, maxSize)
        resolve(canvas.toDataURL('image/jpeg', 0.85))
      }
      img.src = reader.result as string
    }
    reader.readAsDataURL(file)
  })
}

function preparePaymentQrImage(file: File, maxSize = 640): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reject
    reader.onload = () => {
      const img = new Image()
      img.onerror = reject
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(img.width * scale))
        canvas.height = Math.max(1, Math.round(img.height * scale))
        const ctx = canvas.getContext('2d')
        if (!ctx) { resolve(reader.result as string); return }
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        resolve(canvas.toDataURL('image/png'))
      }
      img.src = reader.result as string
    }
    reader.readAsDataURL(file)
  })
}

function MemberAvatar({ member, index, className = '' }: { member?: Member; index?: number; className?: string }) {
  if (member?.avatarUrl) {
    return <span className={`person-avatar ${className}`} style={{ padding: 0, overflow: 'hidden' }}><img src={member.avatarUrl} alt={member.name} style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }} /></span>
  }
  return <span className={`person-avatar ${className}`} style={{ background: memberColor(index ?? 0) }}>{(member?.name ?? '?')[0]}</span>
}

function participantDisplayName(member: Member, ledger?: Ledger) {
  if (!member.isTemporary) return member.name
  const guest = member as PeriodGuest
  const period = ledger?.periods.find((item) => item.id === guest.periodId)
  if (period?.status === 'open') return `${member.name} (khách)`
  const orderedPeriods = [...(ledger?.periods ?? [])].sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id))
  const periodNumber = orderedPeriods.findIndex((item) => item.id === guest.periodId) + 1
  return `${member.name} (khách kỳ ${periodNumber > 0 ? periodNumber : '?'})`
}

function AccountAvatar({
  avatarUrl,
  className = '',
  size = 16,
  fallbackText,
  fallbackBg,
}: {
  avatarUrl?: string | null
  className?: string
  size?: number
  fallbackText?: string | null
  fallbackBg?: string | null
}) {
  if (avatarUrl) {
    return <span className={`account-avatar ${className}`} style={{ padding: 0, overflow: 'hidden' }}><img src={avatarUrl} alt="Avatar" style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }} /></span>
  }
  if (fallbackText) {
    return (
      <span
        className={`account-avatar ${className}`}
        style={{
          background: fallbackBg || '#257b5c',
          color: '#fff',
          fontWeight: 700,
          fontSize: className.includes('large') ? '16px' : '12px',
          borderRadius: '50%',
          display: 'grid',
          placeItems: 'center',
          overflow: 'hidden',
          padding: 0,
        }}
      >
        {fallbackText}
      </span>
    )
  }
  return <span className={`account-avatar ${className}`}><UserRound size={size} /></span>
}
function applyPendingOperations(ledger: Ledger, operations: Operation[]): Ledger {
  return operations.reduce((current, operation) => {
    if (operation.kind === 'expense_upsert') return { ...current, expenses: [operation.record, ...current.expenses.filter((item) => item.id !== operation.record.id)] }
    if (operation.kind === 'expense_delete') return { ...current, expenses: current.expenses.filter((item) => item.id !== operation.recordId) }
    if (operation.kind === 'settlement_upsert') return markClosedPeriodsSettled({ ...current, settlements: [operation.record, ...current.settlements.filter((item) => item.id !== operation.record.id)] })
    if (operation.kind === 'settlement_delete') return { ...current, settlements: current.settlements.filter((item) => item.id !== operation.recordId) }
    if (operation.kind === 'members_update') return { ...current, name: operation.groupName, members: operation.members, ownerAvatarUrl: operation.ownerAvatarUrl ?? current.ownerAvatarUrl }
    if (operation.kind === 'period_guest_upsert') return { ...current, periodGuests: [...(current.periodGuests ?? []).filter((item) => item.id !== operation.record.id), operation.record] }
    const oldPeriod = current.periods.find((period) => period.id === operation.periodId)
    if (!oldPeriod) return current
    const nextPeriod = { ...oldPeriod, endDate: operation.endDate, status: 'settled' as const, settledAt: operation.endDate }
    let next: Ledger = {
      ...current,
      periods: [...current.periods.map((period) => period.id === oldPeriod.id ? nextPeriod : period), operation.nextPeriod],
      expenses: current.expenses.map((expense) => expense.periodId === oldPeriod.id && expense.date > operation.endDate ? { ...expense, periodId: operation.nextPeriod.id } : expense),
      settlements: current.settlements.map((settlement) => settlement.periodId === oldPeriod.id && settlement.date > operation.endDate ? { ...settlement, periodId: operation.nextPeriod.id } : settlement),
    }
    return next
  }, ledger)
}

export default function App() {
  const [ledger, setLedger] = useState<Ledger | null>(null)
  const [cachedMonthlyTotals, setCachedMonthlyTotals] = useState<Record<string, number> | null>(null)
  const computedMonthlyTotals = useMemo(() => ledger ? sumExpenseMonths(ledger.expenses) : {}, [ledger?.expenses])
  const [modal, setModal] = useState<'expense' | 'confirm_settlement' | null>(null)
  const [showCreateLedgerModal, setShowCreateLedgerModal] = useState(false)
  const [showSettlementSection, setShowSettlementSection] = useState(false)
  const [showSettlementHistoryModal, setShowSettlementHistoryModal] = useState(false)
  const [pendingSettlement, setPendingSettlement] = useState<{ fromMemberId: string; toMemberId: string; fromType?: 'member' | 'guest'; toType?: 'member' | 'guest'; amount: number; periodId: string } | null>(null)
  const [pendingSettlementDelete, setPendingSettlementDelete] = useState<Settlement | null>(null)
  // NOTE(VI): Lý do: Bổ sung popup xác nhận trước khi chốt kỳ để tránh bấm nhầm
  // Trước: Bấm Chốt kỳ lập tức chốt luôn không hỏi lại
  // Sau: Hiện popup xác nhận, người dùng bấm "Xác nhận chốt kỳ" mới tiến hành chốt
  // Test: Vào menu Quyết toán -> Bấm Chốt kỳ -> Hiện popup hỏi -> Bấm Quay lại thì đóng popup -> Bấm Xác nhận chốt kỳ thì thực hiện chốt
  const [showClosePeriodConfirm, setShowClosePeriodConfirm] = useState(false)
  const [settlementHistoryPage, setSettlementHistoryPage] = useState(1)
  const [showSettlementFilters, setShowSettlementFilters] = useState(false)
  const [settlementFilters, setSettlementFilters] = useState({ fromDate: '', toDate: '', memberId: '' })
  const [editing, setEditing] = useState<Expense | null>(null)
  // NOTE(VI): Lý do: State lưu khoản chi cần xem chi tiết khi bấm vào icon Info trên hóa đơn đã khóa
  // Trước: Không có modal xem chi tiết hóa đơn đã khóa
  // Sau: Bấm icon Info -> lưu viewingExpense để mở ExpenseDetailModal
  // Test: Bấm icon Info trên hóa đơn đã khóa -> modal xem chi tiết mở lên
  const [viewingExpense, setViewingExpense] = useState<Expense | null>(null)
  const [showExpenseFilters, setShowExpenseFilters] = useState(false)
  const [showBillModal, setShowBillModal] = useState(false)
  const [selectedChartMonth, setSelectedChartMonth] = useState<string | null>(null)
  const monthlyChartRef = useRef<HTMLDivElement>(null)
  const [showSavedStatus, setShowSavedStatus] = useState(false)
  const savedStatusTimerRef = useRef<number | null>(null)
  const [toastMessage, setToastMessage] = useState<string | null>(null)
  const toastTimerRef = useRef<number | null>(null)

  const showToast = useCallback((message: string) => {
    setToastMessage(message)
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null)
      toastTimerRef.current = null
    }, 2800)
  }, [])
  // NOTE(VI): Lý do: Bổ sung payerId để lọc theo người trả trong bộ lọc lịch sử chi tiêu theo yêu cầu người dùng
  // Trước: expenseFilters chỉ có keyword, fromDate, toDate, category, memberId, periodId
  // Sau: Bổ sung payerId vào expenseFilters
  // Test: Chọn Người trả trong bộ lọc -> lọc chính xác các khoản chi do người đó thanh toán
  const [expenseFilters, setExpenseFilters] = useState({ keyword: '', fromDate: '', toDate: '', category: '', memberId: '', periodId: '', payerId: '' })
  const [isOnline, setIsOnline] = useState(navigator.onLine)
  const [pendingCount, setPendingCount] = useState(0)
  const [syncing, setSyncing] = useState(false)
  const syncingRef = useRef(false)
  const lastSyncErrorRef = useRef('')
  const [syncNotice, setSyncNotice] = useState('')
  const [conflictOperation, setConflictOperation] = useState<Operation | null>(null)
  const [sessionReady, setSessionReady] = useState(!isCloudConfigured)
  const [session, setSession] = useState<boolean>(!isCloudConfigured)
  // NOTE(VI): Lý do: Dùng userEmailRef để tránh lỗi stale closure trong các callback bất đồng bộ như hydrate
  // Trước: hydrate tham chiếu userEmail từ closure ban đầu (''), khiến người dùng vừa đăng nhập vẫn bị coi là khách (!userEmail)
  // Sau: userEmailRef luôn được đồng bộ ngay lập tức với state userEmail mới nhất
  // Test: Khách vào bằng ID -> Bấm đăng ký/đăng nhập tài khoản -> App nhận diện đúng ngay lập tức là chủ sổ/thành viên có tài khoản
  const [userEmail, setUserEmail] = useState('')
  const userEmailRef = useRef(userEmail)
  userEmailRef.current = userEmail

  useEffect(() => {
    if (!selectedChartMonth) return
    const handleOutsideClick = (event: PointerEvent) => {
      if (!monthlyChartRef.current?.contains(event.target as Node)) setSelectedChartMonth(null)
    }
    document.addEventListener('pointerdown', handleOutsideClick)
    return () => document.removeEventListener('pointerdown', handleOutsideClick)
  }, [selectedChartMonth])
  const [showAccount, setShowAccount] = useState(false)
  const [accountFocusRename, setAccountFocusRename] = useState(false)
  const [needsSetup, setNeedsSetup] = useState(false)
  // NOTE(VI): Lý do: Đổi giao diện lúc vào app mặc định vào thẳng "Vào sổ chi tiêu nhóm ngay" (hiện ô nhập UUID/link mời ngay), bên dưới là Đăng nhập và Đăng ký theo yêu cầu người dùng
  // Trước: authMode mặc định là 'welcome' với 3 nút bấm
  // Sau: authMode mặc định là 'join_guest' hiện ngay form nhập mã UUID/link mời; bên dưới có link chuyển sang login/signup
  // Test: Mở app trình duyệt mới -> Thấy ngay ô nhập mã sổ chi tiêu/link mời; có nút Đăng nhập và Đăng ký bên dưới
  const [authMode, setAuthMode] = useState<'join_guest' | 'login' | 'signup'>('join_guest')
  const [authError, setAuthError] = useState('')
  const [guestInput, setGuestInput] = useState('')
  const [isJoiningGuest, setIsJoiningGuest] = useState(false)
  const [pendingGuestLedger, setPendingGuestLedger] = useState<Ledger | null>(null)

  const extractUuid = useCallback((input: string): string | null => {
    if (!input) return null
    const match = input.match(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/)
    return match ? match[0].toLowerCase() : null
  }, [])

  // NOTE(VI): Lý do: Hỗ trợ người dùng tham gia sổ trực tiếp qua mã UUID hoặc link mời, sau đó hiện bảng thành viên để chọn mình là ai trong nhóm
  // Trước: Vào thẳng sổ với tên chung là "Khách", không chọn được mình là ai
  // Sau: Tải thông tin sổ xong -> Mở popup chọn thành viên (SelectGuestMemberModal) -> Chọn tên xong mới vào sổ, topbar hiển thị "[Tên] (Không tài khoản)"
  // Test: Nhập mã UUID -> Hiện popup chọn thành viên có avatar -> Bấm chọn thành viên -> Bấm Xác nhận -> Vào sổ đúng tên đã chọn
  const confirmJoinGuest = useCallback(async (selectedMember: Member, targetLedger?: Ledger) => {
    const remote = targetLedger || pendingGuestLedger
    if (!remote) return
    try {
      localStorage.setItem('chia-tien-guest-ledger-id', remote.shareCode || remote.id)
      localStorage.setItem('chia-tien-active-ledger-id', remote.id)
      localStorage.setItem('chia-tien-guest-member-id', selectedMember.id)
      localStorage.setItem('chia-tien-guest-member-name', selectedMember.name)
      localStorage.setItem(`chia-tien-guest-member-id-${remote.id}`, selectedMember.id)
      localStorage.setItem(`chia-tien-guest-member-name-${remote.id}`, selectedMember.name)
    } catch {}

    const queue = await readQueue()
    const merged = queue.length ? applyPendingOperations(remote, queue) : remote
    const normalized = normalizeLedger(merged)
    normalized.currentMemberId = selectedMember.id
    normalized.isGuest = true
    setLedger(normalized)
    await writeLedger(normalized)
    setActiveLedgerId(remote.id)
    setUserLedgers([{
      id: remote.id,
      name: remote.name,
      isOwner: false,
      linkedMemberName: selectedMember.name,
      linkedMemberId: selectedMember.id,
    }])
    setNeedsSetup(false)
    setSession(true)
    setSessionReady(true)
    setPendingGuestLedger(null)
    showToast(`Chào mừng ${selectedMember.name} vào sổ "${remote.name}"!`)
  }, [pendingGuestLedger, showToast])

  const handleJoinGuest = useCallback(async (e?: FormEvent<HTMLFormElement>, directInput?: string) => {
    if (e) e.preventDefault()
    setAuthError('')
    const raw = (directInput ?? guestInput).trim()
    const uuid = extractUuid(raw)
    if (!uuid) {
      setAuthError('Mã sổ không hợp lệ. Vui lòng nhập mã UUID hoặc dán toàn bộ đường link mời.')
      return
    }
    setIsJoiningGuest(true)
    try {
      const remote = await fetchCloudLedger(uuid)
      if (!remote?.id) {
        setAuthError((remote as any)?.error || 'Không tìm thấy sổ chi tiêu tương ứng với mã này. Vui lòng kiểm tra lại mã hoặc hỏi lại chủ sổ.')
        setIsJoiningGuest(false)
        return
      }

      const activeMembers = remote.members?.filter((m) => m.active) || []
      if (activeMembers.length > 0) {
        setPendingGuestLedger(remote)
        setIsJoiningGuest(false)
        return
      }

      await confirmJoinGuest({ id: makeId(), name: 'Khách', active: true, sortOrder: 0 }, remote)
    } catch (err: any) {
      const msg = err?.message || 'Không thể kết nối đến máy chủ.'
      setAuthError(`Lỗi kết nối: ${msg}`)
    } finally {
      setIsJoiningGuest(false)
    }
  }, [confirmJoinGuest, extractUuid, guestInput])

  // NOTE(VI): Lý do: Tự động phát hiện mã mời trên URL (?join=<UUID>) khi mở app để vào thẳng sổ cho khách
  // Trước: Chưa có tính năng vào sổ qua link URL
  // Sau: Đọc query param join, nếu có thì tự động gọi handleJoinGuest và xóa param khỏi URL để giữ URL sạch
  // Test: Mở link dạng http://localhost:5173/?join=<UUID> -> Vào thẳng sổ chi tiêu nhóm mà không hiện màn hình đăng nhập
  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      const searchParams = new URLSearchParams(window.location.search)
      const joinParam = searchParams.get('join')
      if (joinParam) {
        const uuid = extractUuid(joinParam)
        if (uuid) {
          window.history.replaceState({}, document.title, window.location.pathname)
          void handleJoinGuest(undefined, uuid)
        }
      }
    } catch {}
  }, [extractUuid, handleJoinGuest])
  // NOTE(VI): Lý do: Quản lý danh sách sổ (sổ của tôi & sổ được mời) và lưu sổ đang chọn vào localStorage
  // Trước: App chỉ biết duy nhất 1 sổ gắn theo auth.uid() của chủ sổ
  // Sau: Lưu danh sách sổ userLedgers, đọc và lưu activeLedgerId vào localStorage để lần sau vào lại đúng sổ đó
  // Test: Chuyển sang sổ được mời -> F5 lại trang -> vẫn tự động mở tiếp sổ được mời đó
  const [userLedgers, setUserLedgers] = useState<LedgerListItem[]>([])
  const [activeLedgerId, setActiveLedgerId] = useState<string | null>(() => {
    try { return localStorage.getItem('chia-tien-active-ledger-id') } catch { return null }
  })

  // NOTE(VI): Lý do: Đảm bảo fetchMonthlyExpenseTotals không set object rỗng {} ghi đè làm mất biểu đồ
  // Trước: try { setCachedMonthlyTotals(await fetchMonthlyExpenseTotals()) } -> Supabase trả về {} khiến toàn bộ tháng thành 0
  // Sau: Chỉ cập nhật cachedMonthlyTotals khi có dữ liệu thật (Object.keys(totals).length > 0), nếu rỗng thì đặt null để fallback về computedMonthlyTotals
  // Test: F5 tải lại trang -> Biểu đồ giữ nguyên, không bị biến mất
  const refreshMonthlyTotals = useCallback(async () => {
    try {
      const totals = await fetchMonthlyExpenseTotals()
      if (totals && Object.keys(totals).length > 0) {
        setCachedMonthlyTotals(totals)
      } else {
        setCachedMonthlyTotals(null)
      }
    } catch {
      setCachedMonthlyTotals(null)
    }
  }, [])

  const flashSavedStatus = useCallback(() => {
    setShowSavedStatus(true)
    if (savedStatusTimerRef.current !== null) window.clearTimeout(savedStatusTimerRef.current)
    savedStatusTimerRef.current = window.setTimeout(() => {
      setShowSavedStatus(false)
      savedStatusTimerRef.current = null
    }, 2200)
  }, [])

  useEffect(() => () => {
    if (savedStatusTimerRef.current !== null) window.clearTimeout(savedStatusTimerRef.current)
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
  }, [])

  // NOTE(VI): Lý do: Sửa lỗi người dùng đăng nhập tài khoản tạo sổ nhưng bị nhận diện nhầm thành khách/người được mời
  // Trước: hydrate chỉ đọc userEmail từ closure (bị rỗng) nên luôn chạy vào nhánh if (!userEmail), gán isGuest=true và ghi đè isOwner=false
  // Sau: hydrate xác định effectiveEmail từ tham số requestedEmail -> userEmailRef -> Supabase session; khi có email hợp lệ thì xóa sạch cache khách, đặt isGuest=false và cập nhật đúng isOwner từ cloud
  // Test: Đang ở sổ với tư cách khách -> Bấm Đăng nhập bằng mail chủ sổ (chukhactdt@gmail.com) -> Không còn nhãn "(Không tài khoản)" và hiện đúng huy hiệu Chủ sổ 👑
  const hydrate = useCallback(async (cloud = false, requestedGroupId?: string, requestedEmail?: string) => {
    if (!cloud) setCachedMonthlyTotals(null)
    let effectiveEmail = (requestedEmail ?? userEmailRef.current ?? userEmail).trim()
    if (!effectiveEmail && supabase) {
      try {
        const { data: sessionData } = await supabase.auth.getSession()
        effectiveEmail = (sessionData.session?.user?.email ?? '').trim()
      } catch {}
    }
    if (effectiveEmail && effectiveEmail !== userEmail) {
      userEmailRef.current = effectiveEmail
      setUserEmail(effectiveEmail)
    }
    const saved = await readLedger()
    if (saved) { const normalized = normalizeLedger(saved); setLedger(normalized); await writeLedger(normalized) }
    else if (!cloud) {
      const demo = makeDemoLedger()
      setLedger(demo)
      await writeLedger(demo)
    }
    const restoreCachedGuestLedger = async () => {
      if (effectiveEmail || !saved) return false
      let guestLedgerId = ''
      let guestMemberId = ''
      let guestMemberName = ''
      try {
        guestLedgerId = localStorage.getItem('chia-tien-guest-ledger-id') || ''
        guestMemberId = localStorage.getItem(`chia-tien-guest-member-id-${saved.id}`) || localStorage.getItem('chia-tien-guest-member-id') || ''
        guestMemberName = localStorage.getItem(`chia-tien-guest-member-name-${saved.id}`) || localStorage.getItem('chia-tien-guest-member-name') || ''
      } catch {}
      if (!guestLedgerId || (guestLedgerId !== saved.id && guestLedgerId !== saved.shareCode)) return false
      const cachedGuestLedger = normalizeLedger(saved)
      cachedGuestLedger.isGuest = true
      cachedGuestLedger.isOwner = false
      if (guestMemberId) cachedGuestLedger.currentMemberId = guestMemberId
      setLedger(cachedGuestLedger)
      setActiveLedgerId(saved.id)
      setNeedsSetup(false)
      setSyncNotice('Đang dùng dữ liệu sổ đã lưu trên thiết bị; chưa tải được bản mới từ máy chủ.')
      setUserLedgers([{
        id: saved.id,
        name: saved.name,
        isOwner: false,
        linkedMemberName: guestMemberName || cachedGuestLedger.members.find((member) => member.id === guestMemberId)?.name || 'Khách',
        linkedMemberId: guestMemberId || null,
        shareCode: saved.shareCode || saved.id,
      }])
      await writeLedger(cachedGuestLedger)
      return true
    }
    setPendingCount((await readQueue()).length)
    if (cloud && isOnline) {
      try {
        let targetId = requestedGroupId
        if (!targetId) {
          try { targetId = localStorage.getItem('chia-tien-active-ledger-id') || undefined } catch {}
        }
        let list: LedgerListItem[] = []
        try {
          list = await fetchUserLedgers()
          setUserLedgers(list)
        } catch {}

        // NOTE(VI): Lý do: Tự động hiển thị nhóm được mời lên trước cho tài khoản chưa tạo nhóm theo yêu cầu người dùng
        // Trước: Khi tài khoản chưa tạo nhóm, targetId rỗng hoặc chưa chọn sổ thì fetchCloudLedger(undefined) bị lỗi "no ledger", app hiển thị form tạo nhóm dù đã được add vào nhóm khác
        // Sau: Nếu tài khoản chưa tạo nhóm cá nhân (!hasOwned) và có nhóm được mời (invitedList.length > 0):
        //      - Nếu chưa có targetId, hoặc targetId là 'uncreated-personal-ledger', hoặc targetId không có trong list -> tự động chọn nhóm được mời đầu tiên
        //      - Khi người dùng chủ động đổi sổ khác trong popup Tài khoản thì lưu vào localStorage và giữ nguyên sổ đó cho đến khi đổi tiếp
        // Test: Tài khoản mới chưa tạo nhóm nhưng được nick khác add vào nhóm -> vừa vào app tự động mở ngay nhóm được mời; nếu có nhiều nhóm được mời thì đổi trong Tài khoản và nhớ lựa chọn
        const hasOwned = list.some((l) => l.isOwner)
        const invitedList = list.filter((l) => !l.isOwner)
        if (!hasOwned && invitedList.length > 0) {
          const validTarget = targetId && list.some((l) => l.id === targetId && l.id !== 'uncreated-personal-ledger')
          if (!validTarget) {
            targetId = invitedList[0].id
            try { localStorage.setItem('chia-tien-active-ledger-id', targetId) } catch {}
          }
        }

        let remote: Ledger | null = null
        if (targetId && targetId !== 'uncreated-personal-ledger') {
          remote = await fetchCloudLedger(targetId)
        } else if (!targetId) {
          remote = await fetchCloudLedger(undefined)
        }
        if (!remote?.id && targetId && targetId !== 'uncreated-personal-ledger') {
          const fallbackIds = [saved?.shareCode, saved?.id]
          try { fallbackIds.push(localStorage.getItem('chia-tien-active-ledger-id') || undefined) } catch {}
          for (const fallbackId of fallbackIds) {
            if (!fallbackId || fallbackId === targetId || fallbackId === 'uncreated-personal-ledger') continue
            try {
              const fallbackRemote = await fetchCloudLedger(fallbackId)
              if (fallbackRemote?.id) { remote = fallbackRemote; break }
            } catch {}
          }
          if (!remote?.id) {
            try { localStorage.removeItem('chia-tien-active-ledger-id') } catch {}
            remote = await fetchCloudLedger(undefined)
          }
        }

        // NOTE(VI): Lý do: Ưu tiên thông minh 100% bằng code frontend, không cần chạy lệnh SQL trên Supabase
        // Trường hợp người dùng vào lần đầu (chưa có targetId lưu trong localStorage):
        // Nếu sổ cá nhân đang mở chưa có khoản chi nào (remote.expenses.length === 0),
        // và người dùng có sổ nhóm được mời: kiểm tra xem sổ nhóm đó có khoản chi hay không.
        // Nếu có khoản chi -> tự động ưu tiên mở sổ nhóm đó và lưu vào localStorage.
        // Khi người dùng chủ động bấm chuyển lại sổ cá nhân trong popup Tài khoản:
        // -> targetId được ghi vào localStorage, các lần sau luôn mở đúng sổ cá nhân mà không chạy đoạn ưu tiên này nữa.
        // Test: Nick mới có sổ cá nhân 0đ và được mời vào sổ nhóm có khoản chi -> lần đầu tự động vào sổ nhóm; bấm chuyển về sổ cá nhân -> F5 lại vẫn mở sổ cá nhân
        if (!targetId && remote?.id && remote.isOwner !== false && remote.expenses.length === 0 && list.length > 1) {
          const invited = list.find((l) => !l.isOwner)
          if (invited) {
            try {
              const invitedRemote = await fetchCloudLedger(invited.id)
              if (invitedRemote?.id && invitedRemote.expenses.length > 0) {
                remote = invitedRemote
              }
            } catch {}
          }
        }

        const isSkippedSetup = typeof window !== 'undefined' && localStorage.getItem('chia-tien-skipped-setup') === 'true'

        if (!remote?.id) {
          if (await restoreCachedGuestLedger()) return
          if (isSkippedSetup && !hasOwned) {
            const placeholder: Ledger = {
              id: 'uncreated-personal-ledger',
              name: 'Sổ chi tiêu',
              members: [],
              periods: [{ id: makeId(), startDate: today(), endDate: null, status: 'open', settledAt: null }],
              expenses: [],
              settlements: [],
              isOwner: true,
            }
            setLedger(placeholder)
            setActiveLedgerId('uncreated-personal-ledger')
            setNeedsSetup(false)
          } else {
            setNeedsSetup(true)
          }
        } else {
          try {
            if (remote.isOwner !== false) {
              localStorage.removeItem('chia-tien-skipped-setup')
            }
            localStorage.setItem('chia-tien-active-ledger-id', remote.id)
            setActiveLedgerId(remote.id)
          } catch {}
          // NOTE(VI): Lý do: Gộp hàng đợi thao tác chưa đồng bộ (queue) vào remote để tránh ghi đè làm mất khoản chi offline khi tải lại trang
          // Trước: const normalized = normalizeLedger(remote) ghi đè thẳng bản server, làm mất các khoản chi chưa kịp đẩy lên
          // Sau: applyPendingOperations(remote, queue) bảo toàn tất cả khoản chi đang chờ sync
          // Test: Thêm khoản chi offline hoặc chưa sync -> F5 trang web -> khoản chi vẫn hiển thị đầy đủ
          const queue = await readQueue()
          const merged = queue.length ? applyPendingOperations(remote, queue) : remote
          const normalized = normalizeLedger(merged)
          if (!effectiveEmail) {
            let gId: string | null = null
            let gName: string | null = null
            try {
              gId = localStorage.getItem(`chia-tien-guest-member-id-${remote.id}`) || localStorage.getItem('chia-tien-guest-member-id')
              gName = localStorage.getItem(`chia-tien-guest-member-name-${remote.id}`) || localStorage.getItem('chia-tien-guest-member-name')
            } catch {}
            if (gId) {
              normalized.currentMemberId = gId
            }
            normalized.isGuest = true
            setUserLedgers([{
              id: remote.id,
              name: remote.name,
              isOwner: false,
              linkedMemberName: gName || (gId ? normalized.members.find((m) => m.id === gId)?.name : null) || 'Khách',
              linkedMemberId: gId || null,
            }])
          } else {
            normalized.isGuest = false
            try {
              localStorage.removeItem('chia-tien-guest-ledger-id')
              localStorage.removeItem('chia-tien-guest-member-id')
              localStorage.removeItem('chia-tien-guest-member-name')
              localStorage.removeItem(`chia-tien-guest-member-id-${remote.id}`)
              localStorage.removeItem(`chia-tien-guest-member-name-${remote.id}`)
            } catch {}
            if (remote.isOwner !== undefined) {
              normalized.isOwner = remote.isOwner !== false
            }
            setUserLedgers((prev) => {
              if (prev.length === 0) {
                return [{
                  id: remote!.id,
                  name: remote!.name,
                  isOwner: remote!.isOwner !== false,
                  ownerEmail: effectiveEmail,
                  shareCode: remote!.shareCode || remote!.id,
                }]
              }
              return prev.map((item) =>
                item.id === remote!.id
                  ? { ...item, name: remote!.name, isOwner: remote!.isOwner !== false, shareCode: remote!.shareCode || item.shareCode }
                  : item
              )
            })
          }
          setLedger(normalized)
          await writeLedger(normalized)
          setNeedsSetup(false)
          await refreshMonthlyTotals()
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : (error as any)?.message || ''
        const isSkippedSetup = typeof window !== 'undefined' && localStorage.getItem('chia-tien-skipped-setup') === 'true'
        if (message.toLowerCase().includes('no ledger') || message.toLowerCase().includes('not found')) {
          if (await restoreCachedGuestLedger()) return
          if (isSkippedSetup) {
            const placeholder: Ledger = {
              id: 'uncreated-personal-ledger',
              name: 'Sổ chi tiêu',
              members: [],
              periods: [{ id: makeId(), startDate: today(), endDate: null, status: 'open', settledAt: null }],
              expenses: [],
              settlements: [],
              isOwner: true,
            }
            setLedger(placeholder)
            setActiveLedgerId('uncreated-personal-ledger')
            setNeedsSetup(false)
          } else {
            setNeedsSetup(true)
          }
        } else {
          setSyncNotice(message ? `Không tải được dữ liệu: ${message}` : 'Không tải được dữ liệu mới. Đang hiển thị bản lưu trên thiết bị.')
          const savedFallback = await readLedger()
          if (!savedFallback) {
            const demo = makeDemoLedger()
            setLedger(demo)
            await writeLedger(demo)
          }
        }
      }
    }
  }, [isOnline, refreshMonthlyTotals, userEmail])

  // NOTE(VI): Lý do: Hỗ trợ mở và sử dụng app hoàn toàn khi mất mạng (Offline) mà không bị văng ra màn hình đăng nhập hoặc treo ở màn hình tải
  // Trước: Khi mất mạng và bấm F5 / mở lại app, nếu token Supabase cần refresh qua mạng bị lỗi thì getSession()/onAuthStateChange trả về null, khiến app xóa ledger trên RAM và bắt đăng nhập lại (hoặc treo nếu promise lỗi)
  // Sau: Lưu trạng thái đã đăng nhập (chia-tien-offline-email) và kiểm tra dữ liệu sổ trong IndexedDB (readLedger). Khi mất mạng (!navigator.onLine) hoặc lỗi mạng lúc getSession, tự động khôi phục phiên offline và nạp ngay sổ chi tiêu từ IndexedDB
  // Test: Đăng nhập mở app -> tắt mạng (Offline) -> bấm F5 tải lại trang -> App vào thẳng sổ chi tiêu từ DB offline, thêm/sửa khoản chi bình thường
  useEffect(() => {
    if (!supabase) { void hydrate(false); return }
    let cancelled = false

    const tryRestoreOfflineSession = async () => {
      const saved = await readLedger()
      let cachedEmail = ''
      let guestId = ''
      try {
        cachedEmail = localStorage.getItem('chia-tien-offline-email') ?? ''
        guestId = localStorage.getItem('chia-tien-guest-ledger-id') ?? ''
      } catch {}
      if (cancelled) return false
      if (saved || cachedEmail || guestId) {
        setUserEmail((prev) => prev || cachedEmail)
        setSession(true)
        setSessionReady(true)
        void hydrate(false, guestId || undefined)
        return true
      }
      return false
    }

    if (!navigator.onLine) {
      void tryRestoreOfflineSession().then((restored) => {
        if (!restored && !cancelled) setSessionReady(true)
      })
    }

    void supabase.auth.getSession()
      .then(async ({ data }) => {
        if (cancelled) return
        const authenticated = Boolean(data.session)
        if (authenticated) {
          const email = data.session?.user.email ?? ''
          try {
            localStorage.setItem('chia-tien-offline-email', email || 'offline')
            localStorage.removeItem('chia-tien-guest-ledger-id')
            localStorage.removeItem('chia-tien-guest-member-id')
            localStorage.removeItem('chia-tien-guest-member-name')
          } catch {}
          userEmailRef.current = email
          setUserEmail(email)
          setSession(true)
          setSessionReady(true)
          void hydrate(true, undefined, email)
        } else if (!navigator.onLine) {
          const restored = await tryRestoreOfflineSession()
          if (!restored && !cancelled) {
            setSession(false)
            setSessionReady(true)
          }
        } else {
          // NOTE(VI): Lý do: Khôi phục phiên khách (guest) nếu trước đó đã vào sổ bằng mã UUID
          // Trước: Nếu không có auth session -> lập tức setSession(false) bắt đăng nhập
          // Sau: Kiểm tra chia-tien-guest-ledger-id; nếu có -> duy trì phiên khách và nạp sổ
          // Test: Vào sổ bằng mã UUID -> F5 tải lại trang -> vẫn ở trong sổ, không bị quay lại màn hình Welcome
          let guestId: string | null = null
          try { guestId = localStorage.getItem('chia-tien-guest-ledger-id') } catch {}
          if (guestId) {
            setUserEmail('')
            setSession(true)
            setSessionReady(true)
            void hydrate(true, guestId)
          } else {
            setUserEmail('')
            setSession(false)
            setSessionReady(true)
          }
        }
      })
      .catch(async () => {
        if (cancelled) return
        const restored = await tryRestoreOfflineSession()
        if (!restored && !cancelled) {
          setSessionReady(true)
        }
      })

    const { data: listener } = supabase.auth.onAuthStateChange((event, authSession) => {
      if (cancelled) return
      const authenticated = Boolean(authSession)
      if (authenticated) {
        const email = authSession?.user.email ?? ''
        try {
          localStorage.setItem('chia-tien-offline-email', email || 'offline')
          localStorage.removeItem('chia-tien-guest-ledger-id')
          localStorage.removeItem('chia-tien-guest-member-id')
          localStorage.removeItem('chia-tien-guest-member-name')
        } catch {}
        userEmailRef.current = email
        setUserEmail(email)
        setSession(true)
        setSessionReady(true)
        void hydrate(true, undefined, email)
      } else if (!navigator.onLine && event !== 'SIGNED_OUT') {
        void tryRestoreOfflineSession()
      } else {
        let guestId: string | null = null
        try { guestId = localStorage.getItem('chia-tien-guest-ledger-id') } catch {}
        if (guestId && event !== 'SIGNED_OUT') {
          setUserEmail('')
          setSession(true)
          setSessionReady(true)
          void hydrate(true, guestId)
        } else {
          try {
            localStorage.removeItem('chia-tien-skipped-setup')
            localStorage.removeItem('chia-tien-active-ledger-id')
            localStorage.removeItem('chia-tien-guest-ledger-id')
            localStorage.removeItem('chia-tien-guest-member-id')
            localStorage.removeItem('chia-tien-guest-member-name')
          } catch {}
          setUserEmail('')
          setUserLedgers([])
          setSession(false)
          setSessionReady(true)
          setLedger(null)
          setNeedsSetup(false)
          setShowAccount(false)
        }
      }
    })
    return () => {
      cancelled = true
      listener.subscription.unsubscribe()
    }
  }, [hydrate])

  useEffect(() => {
    const online = () => setIsOnline(true)
    const offline = () => setIsOnline(false)
    window.addEventListener('online', online); window.addEventListener('offline', offline)
    return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offline) }
  }, [])

  const processQueue = useCallback(async () => {
    if (!isCloudConfigured || !session || !isOnline || syncingRef.current || conflictOperation) return false
    const queue = await readQueue()
    if (!queue.length) return true
    syncingRef.current = true; setSyncing(true)
    let currentOperation: Operation | null = null
    try {
      for (const operation of queue) {
        currentOperation = operation
        try {
          await syncOperation(operation)
          await removeOperation(operation.opId)
        } catch (opErr: any) {
          const opMsg = String(opErr?.message || opErr || '').toLowerCase()
          // NOTE(VI): Lý do: Chỉ xóa thao tác chốt kỳ nếu kỳ đó thực sự đã được chốt từ trước trên server (period cannot be closed).
          // Tuyệt đối không được nuốt lỗi settlement_period_one_open_per_group vì nếu xóa thao tác thì fetchCloudLedger sẽ lấy dữ liệu cũ chưa chốt đè lên máy người dùng.
          // Trước: Xóa thao tác khi gặp settlement_period_one_open_per_group -> làm mất kỳ chốt cục bộ và bị server đè lại dữ liệu cũ ngày 4
          // Sau: Giữ nguyên thao tác, throw lỗi cụ thể để bảo vệ dữ liệu cục bộ không bị đè và hướng dẫn người dùng cập nhật SQL trên Supabase
          // Test: Bấm chốt kỳ khi Supabase chưa cập nhật SQL -> Dữ liệu kỳ mới và dấu ĐÃ THANH TOÁN được giữ nguyên, không bị giật lùi về ngày 4
          if (operation.kind === 'period_close' && opMsg.includes('period cannot be closed')) {
            await removeOperation(operation.opId)
            continue
          }
          if (opMsg.includes('settlement_period_one_open_per_group')) {
            throw new Error('Supabase cần cập nhật hàm chốt kỳ. Vui lòng mở Supabase SQL Editor và chạy file migration mới nhất')
          }
          throw opErr
        }
      }
      let fresh: Ledger
      try {
        fresh = await fetchCloudLedger()
      } catch (refreshError: any) {
        // Every queued write above was accepted and removed from the queue. A failing
        // read-after-write must not be reported as a failed save or keep the edit form open.
        const remainingQueue = await readQueue()
        const rawMsg = refreshError instanceof Error ? refreshError.message : (refreshError?.message || 'Không tải được dữ liệu mới nhất')
        const message = String(rawMsg).replace(/\.+$/, '')
        lastSyncErrorRef.current = ''
        setSyncNotice(`Đã đồng bộ lên Supabase, nhưng chưa tải lại được dữ liệu mới nhất: ${message}`)
        setPendingCount(remainingQueue.length)
        flashSavedStatus()
        return true
      }
      // NOTE(VI): Lý do: Bảo vệ các khoản chi vừa thêm trong lúc đang sync; tránh việc fetchCloudLedger đè mất khoản chi mới thêm
      // Trước: setLedger(fresh) ghi đè thẳng bản server, làm mất khoản chi vừa nhập nếu người dùng lưu khoản chi trong lúc syncOperation đang chạy
      // Sau: Đọc lại queue sau vòng lặp; nếu còn thao tác mới thì merge qua applyPendingOperations trước khi lưu
      // Test: Thêm liên tục 2 khoản chi -> không bao giờ có tình trạng khoản chi thứ 2 bị biến mất tạm thời
      const remainingQueue = await readQueue()
      const merged = remainingQueue.length ? applyPendingOperations(fresh, remainingQueue) : fresh
      setLedger(merged); await writeLedger(merged)
      await refreshMonthlyTotals()
      setPendingCount(remainingQueue.length); setSyncNotice(''); flashSavedStatus()
      lastSyncErrorRef.current = ''
      return true
    } catch (error: any) {
      // NOTE(VI): Lý do: Lấy chính xác thông điệp lỗi từ Supabase/PostgreSQL thay vì gán cứng 'Không thể đồng bộ lúc này' khi error không phải instanceof Error
      // Trước: const message = error instanceof Error ? error.message : 'Không thể đồng bộ lúc này.'
      // Sau: Lấy message từ error object và bỏ dấu chấm thừa
      // Test: Khi có lỗi đồng bộ, banner hiển thị rõ lý do cụ thể
      const rawMsg = error instanceof Error ? error.message : (error?.message || error?.details || 'Không thể đồng bộ lúc này')
      const message = String(rawMsg).replace(/\.+$/, '')
      lastSyncErrorRef.current = message
      if (message.toLowerCase().includes('conflict') || message.toLowerCase().includes('changed')) {
        setConflictOperation(currentOperation)
        setSyncNotice('Sổ đã thay đổi trên thiết bị khác. Chọn cách xử lý trước khi tiếp tục đồng bộ.')
      } else {
        setSyncNotice(isOnline ? `Lỗi đồng bộ: ${message}. Dữ liệu vẫn được lưu trên thiết bị.` : 'Đang offline. Thay đổi vẫn được lưu trên thiết bị và sẽ đồng bộ khi có mạng.')
      }
      return false
    } finally { syncingRef.current = false; setSyncing(false); setPendingCount((await readQueue()).length) }
  }, [conflictOperation, flashSavedStatus, isOnline, refreshMonthlyTotals, session])

  useEffect(() => { void processQueue() }, [processQueue, pendingCount])

  async function resolveConflict(reapply: boolean) {
    if (!conflictOperation || !isOnline) return
    try {
      const remote = await fetchCloudLedger()
      let keptOperation = conflictOperation
      if (reapply && conflictOperation.kind === 'expense_upsert') {
        const serverVersion = remote.expenses.find((expense) => expense.id === conflictOperation.record.id)
        keptOperation = { ...conflictOperation, expectedUpdatedAt: serverVersion?.updatedAt ?? null }
        await replaceOperation(keptOperation)
      } else if (reapply && conflictOperation.kind === 'expense_delete') {
        const serverVersion = remote.expenses.find((expense) => expense.id === conflictOperation.recordId)
        if (serverVersion) {
          keptOperation = { ...conflictOperation, expectedUpdatedAt: serverVersion.updatedAt }
          await replaceOperation(keptOperation)
        } else await removeOperation(conflictOperation.opId)
      } else await removeOperation(conflictOperation.opId)
      const queue = await readQueue()
      const visible = applyPendingOperations(remote, queue)
      setLedger(visible); await writeLedger(visible)
      if (queue.length) setCachedMonthlyTotals(sumExpenseMonths(visible.expenses))
      else await refreshMonthlyTotals()
      setConflictOperation(null); setSyncNotice('')
      setPendingCount(queue.length)
      if (!queue.length) flashSavedStatus()
    } catch (error) { setSyncNotice(error instanceof Error ? error.message : 'Không tải được dữ liệu mới nhất.') }
  }

  // NOTE(VI): Lý do: Thêm hàm giải phóng hàng đợi bị kẹt khi thao tác không thể đồng bộ lên máy chủ, cho phép người dùng khôi phục trạng thái chuẩn từ cloud.
  // Trước: Nếu thao tác trong queue bị server từ chối, queue bị kẹt vĩnh viễn không thể sync tiếp
  // Sau: Cung cấp tùy chọn hủy hàng đợi kẹt và tải lại dữ liệu mới nhất từ máy chủ
  // Test: Bấm nút "Xóa hàng đợi" trên banner lỗi -> hàng đợi được dọn sạch, tải lại snapshot từ cloud
  async function discardPendingQueue() {
    if (!confirm('Bỏ qua các thay đổi chưa đồng bộ bị kẹt và tải lại dữ liệu mới nhất từ máy chủ?')) return
    await clearQueue()
    setPendingCount(0)
    setConflictOperation(null)
    setSyncNotice('')
    await hydrate(true)
  }

  async function commitOperation(operation: Operation, update: (current: Ledger) => Ledger) {
    if (!ledger) return
    const next = update(ledger)
    setLedger(next); await writeLedger(next)
    if (operation.kind === 'expense_upsert' || operation.kind === 'expense_delete') setCachedMonthlyTotals(sumExpenseMonths(next.expenses))
    if (isCloudConfigured) await queueOperation({ ...operation, groupId: ledger.id })
    setPendingCount((await readQueue()).length)
    if (!isCloudConfigured) { setSyncNotice(''); flashSavedStatus() }
    else if (!isOnline) setSyncNotice('Đang offline. Thay đổi sẽ đồng bộ khi có mạng.')
  }

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setAuthError('')
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email') ?? '').trim(); const password = String(form.get('password') ?? '')
    try {
      if (authMode === 'signup') await signUp(email, password)
      else await signIn(email, password)
    } catch (error) { setAuthError(error instanceof Error ? error.message : 'Không thể đăng nhập.') }
  }

  async function createLedger(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const names = [1, 2, 3, 4].map((i) => String(form.get(`member${i}`) ?? '').trim())
    if (names.some((name) => !name)) return
    try {
      const created = normalizeLedger(await initializeCloudLedger(String(form.get('name') ?? 'Sổ chi tiêu'), names))
      try {
        localStorage.removeItem('chia-tien-skipped-setup')
        localStorage.setItem('chia-tien-active-ledger-id', created.id)
        setActiveLedgerId(created.id)
        const list = await fetchUserLedgers()
        setUserLedgers(list)
      } catch {}
      setLedger(created); await writeLedger(created); setNeedsSetup(false)
      await refreshMonthlyTotals()
    } catch (error) { setAuthError(error instanceof Error ? error.message : 'Không tạo được sổ.') }
  }

  // NOTE(VI): Lý do: Bổ sung chức năng "Thiết lập nhóm sau" để người dùng có thể bỏ qua form tạo nhóm khi vừa tạo tài khoản và đi vào giao diện app ngay
  // Trước: Bắt buộc người dùng phải điền tên sổ và 4 thành viên mới được vào app
  // Sau: Thêm nút "Thiết lập nhóm sau", lưu trạng thái bỏ qua vào localStorage; nếu đã có sổ được mời thì tự động mở sổ đó, nếu chưa thì hiển thị giao diện sổ chi tiêu (chưa tạo)
  // Test: Tạo nick mới -> Ở form Bắt đầu sổ mới, bấm "Thiết lập nhóm sau" -> Vào thẳng giao diện app; vào Tài khoản vẫn thấy dòng Sổ chi tiêu (chưa tạo) để tạo sau
  async function handleSkipSetup() {
    try {
      localStorage.setItem('chia-tien-skipped-setup', 'true')
    } catch {}

    let list: LedgerListItem[] = []
    try {
      list = await fetchUserLedgers()
      setUserLedgers(list)
    } catch {}

    const invited = list.find((l) => !l.isOwner)
    if (invited) {
      try {
        localStorage.setItem('chia-tien-active-ledger-id', invited.id)
        setActiveLedgerId(invited.id)
        const remote = await fetchCloudLedger(invited.id)
        if (remote?.id) {
          const normalized = normalizeLedger(remote)
          setLedger(normalized)
          await writeLedger(normalized)
          setNeedsSetup(false)
          await refreshMonthlyTotals()
          return
        }
      } catch {}
    }

    const placeholder: Ledger = {
      id: 'uncreated-personal-ledger',
      name: 'Sổ chi tiêu',
      members: [],
      periods: [{ id: makeId(), startDate: today(), endDate: null, status: 'open', settledAt: null }],
      expenses: [],
      settlements: [],
      isOwner: true,
    }
    setLedger(placeholder)
    setActiveLedgerId('uncreated-personal-ledger')
    setNeedsSetup(false)
  }

  if (isCloudConfigured && !sessionReady) return <div className="loading-screen"><div className="brand-mark"><Wallet /></div><p>Đang mở sổ chi tiêu...</p></div>
  // NOTE(VI): Lý do: Hỗ trợ 3 lựa chọn khi vào app lần đầu: Đăng nhập, Đăng ký, Vào sổ chi tiêu nhóm ngay (không cần tài khoản)
  // Trước: Chỉ có form Đăng nhập và link chuyển sang Đăng ký
  // Sau: Mặc định hiển thị màn hình 'welcome' với 3 nút bấm:
  //      1. 'Vào sổ chi tiêu nhóm ngay': Mở ô nhập mã UUID hoặc dán link mời để vào ngay
  //      2. 'Đăng nhập': Giữ nguyên logic đăng nhập
  //      3. 'Đăng ký tài khoản': Giữ nguyên logic đăng ký
  // Test: Mở app ở trình duyệt mới -> Thấy 3 lựa chọn rõ ràng; bấm vào từng nút chuyển đúng form và có nút quay lại
  // NOTE(VI): Lý do: Đổi giao diện lúc vào app mặc định vào thẳng "Vào sổ chi tiêu nhóm ngay" (hiện ô nhập UUID/link mời ngay), bên dưới là Đăng nhập và Đăng ký theo yêu cầu người dùng
  // Trước: Mặc định hiện 3 nút bấm lựa chọn (welcome mode)
  // Sau: Mặc định hiện ngay form nhập mã UUID để người dùng vào sổ nhanh nhất có thể; bên dưới có link/nút chuyển sang Đăng nhập và Đăng ký
  // Test: Mở app trình duyệt mới -> Thấy ngay ô nhập mã sổ chi tiêu/link mời; có nút Đăng nhập và Đăng ký bên dưới
  if (isCloudConfigured && !session) return (
    <div className="auth-screen">
      <div className="auth-card">
        <div style={{ display: 'grid', placeItems: 'center', margin: '0 auto 16px', color: 'var(--green, #257b5c)' }}>
          <Wallet size={46} strokeWidth={2} />
        </div>
        <span className="eyebrow">ĐI CHƠI, CHIA TIỀN</span>

        {authMode === 'join_guest' && (
          <>
            <h1 style={{ marginBottom: '8px' }}>Vào sổ chi tiêu nhóm</h1>
            <p style={{ color: '#687066', fontSize: '13px', lineHeight: 1.5, marginBottom: '16px' }}>
              Dán mã sổ (UUID) để vào nhóm ngay mà không cần tạo tài khoản.
            </p>
            <form onSubmit={(e) => void handleJoinGuest(e)} className="auth-form">
              <label>
                Mã sổ (UUID)
                <input
                  name="guestInput"
                  type="text"
                  required
                  autoFocus
                  value={guestInput}
                  onChange={(e) => setGuestInput(e.target.value)}
                  placeholder="Dán mã UUID tại đây..."
                />
              </label>
              {authError && <div className="form-error">{authError}</div>}
              <button
                className="button primary full"
                type="submit"
                disabled={isJoiningGuest}
                style={{ height: '42px', marginTop: '4px' }}
              >
                {isJoiningGuest ? (
                  <>
                    <RefreshCw size={15} className="spin" /> Đang tải sổ...
                  </>
                ) : (
                  <>
                    <ArrowRight size={16} /> Vào sổ ngay
                  </>
                )}
              </button>
            </form>

            <div style={{ marginTop: '20px', paddingTop: '16px', borderTop: '1px solid #f0f0ee', display: 'flex', flexDirection: 'column', gap: '8px', textAlign: 'center' }}>
              <button
                type="button"
                className="text-button"
                onClick={() => { setAuthError(''); setAuthMode('login') }}
                style={{ fontSize: '12px', fontWeight: 600 }}
              >
                <LogIn size={14} style={{ display: 'inline', verticalAlign: '-2px', marginRight: '4px' }} /> Đã có tài khoản? Đăng nhập
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() => { setAuthError(''); setAuthMode('signup') }}
                style={{ fontSize: '12px', color: '#687066' }}
              >
                <UserPlus size={14} style={{ display: 'inline', verticalAlign: '-2px', marginRight: '4px' }} /> Tạo tài khoản quản lý mới
              </button>
            </div>
          </>
        )}

        {authMode === 'login' && (
          <>
            <h1>Chào bạn trở lại</h1>
            <p>Đăng nhập để mở sổ chi tiêu của nhóm.</p>
            <form onSubmit={(event) => void submitAuth(event)} className="auth-form">
              <label>Email<input name="email" type="email" required placeholder="ban@email.com" /></label>
              <label>Mật khẩu<input name="password" type="password" minLength={6} required placeholder="Ít nhất 6 ký tự" /></label>
              {authError && <div className="form-error">{authError}</div>}
              <button className="button primary full" type="submit">Đăng nhập</button>
            </form>
            <button
              type="button"
              className="text-button"
              onClick={() => { setAuthError(''); setAuthMode('join_guest') }}
              style={{ marginTop: '14px', fontWeight: 600 }}
            >
              ← Vào sổ bằng mã sổ (Không cần tài khoản)
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => { setAuthError(''); setAuthMode('signup') }}
              style={{ color: '#687066', marginTop: '4px' }}
            >
              Chưa có tài khoản? Tạo mới
            </button>
          </>
        )}

        {authMode === 'signup' && (
          <>
            <h1>Tạo tài khoản quản lý</h1>
            <p>Đăng ký để tạo và lưu trữ các sổ chi tiêu của bạn.</p>
            <form onSubmit={(event) => void submitAuth(event)} className="auth-form">
              <label>Email<input name="email" type="email" required placeholder="ban@email.com" /></label>
              <label>Mật khẩu<input name="password" type="password" minLength={6} required placeholder="Ít nhất 6 ký tự" /></label>
              {authError && <div className="form-error">{authError}</div>}
              <button className="button primary full" type="submit">Tạo tài khoản</button>
            </form>
            <button
              type="button"
              className="text-button"
              onClick={() => { setAuthError(''); setAuthMode('join_guest') }}
              style={{ marginTop: '14px', fontWeight: 600 }}
            >
              ← Vào sổ bằng mã sổ (Không cần tài khoản)
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => { setAuthError(''); setAuthMode('login') }}
              style={{ color: '#687066', marginTop: '4px' }}
            >
              Đã có tài khoản? Đăng nhập
            </button>
            <p className="hint">Nếu email cần xác nhận, hãy mở liên kết trong hộp thư trước khi đăng nhập.</p>
          </>
        )}
      </div>
      {pendingGuestLedger && (
        <SelectGuestMemberModal
          ledger={pendingGuestLedger}
          onSelect={(member) => void confirmJoinGuest(member)}
          onClose={() => setPendingGuestLedger(null)}
        />
      )}
    </div>
  )
  // NOTE(VI): Lý do: Bỏ nền vuông màu xanh, icon ví phóng to nét vẽ màu xanh theo yêu cầu người dùng
  // Trước: <div className="brand-mark"><Wallet /></div> (nền vuông xanh, icon trắng 20px)
  // Sau: Icon Wallet to 46px, nét vẽ màu xanh var(--green), không có nền vuông
  // Test: Tạo tài khoản mới hoặc vào màn hình Bắt đầu sổ mới -> Thấy icon ví nét vẽ xanh to rõ ràng, không có ô vuông nền
  if (needsSetup && isCloudConfigured) return <div className="auth-screen"><div className="auth-card setup-card"><div style={{ display: 'grid', placeItems: 'center', margin: '0 auto 16px', color: 'var(--green, #257b5c)' }}><Wallet size={46} strokeWidth={2} /></div><span className="eyebrow">BẮT ĐẦU SỔ MỚI</span><h1>Nhóm mình có những ai?</h1><p>Đặt tên sổ và điền tên bốn thành viên. Bạn có thể đổi tên sau.</p>
    <form onSubmit={(event) => void createLedger(event)} className="auth-form"><label>Tên sổ<input name="name" defaultValue="Sổ chi tiêu" required /></label><div className="member-input-grid">{['Thành viên 1', 'Thành viên 2', 'Thành viên 3', 'Thành viên 4'].map((label, i) => <label key={label}>{label}<input name={`member${i + 1}`} placeholder={['Linh', 'Minh', 'Anh', 'Huy'][i]} required /></label>)}</div>{authError && <div className="form-error">{authError}</div>}<button className="button primary full">Tạo sổ chi tiêu</button><button type="button" className="button secondary full" onClick={() => void handleSkipSetup()}>Thiết lập nhóm sau</button></form>
  </div></div>
  if (!ledger) return <div className="loading-screen"><p>Đang chuẩn bị sổ chi tiêu...</p></div>

  const selectedPeriod = ledger.periods.find((period) => period.status === 'open') ?? [...ledger.periods].sort((a, b) => b.startDate.localeCompare(a.startDate))[0]
  const activeMembers = ledger.members.filter((member) => member.active)
  const allParticipants: Member[] = [...ledger.members, ...(ledger.periodGuests ?? [])]
  const balances = getBalances(ledger)
  // NOTE(VI): Lý do: Ẩn thành viên có số dư 0đ ở phần Số dư hiện tại theo yêu cầu người dùng
  // Trước: calculationMembers lọc theo financiallyInvolved (ai từng chi tiêu/chia tiền thì luôn hiển thị kể cả khi số dư đã về 0đ)
  // Sau: Chỉ hiển thị các thành viên có số dư khác 0 (balances.get(member.id) !== 0); thành viên có số dư 0đ sẽ tự động được ẩn
  // Test: Thành viên chuyển tiền xong về 0đ -> lập tức ẩn khỏi Số dư hiện tại, chỉ hiện những ai còn nợ (-) hoặc cần nhận (+)
  const calculationMembers = allParticipants.filter((member) => member.active && (balances.get(member.id) ?? 0) !== 0)
  const suggestions = suggestSettlements(ledger)
  const unpaidTotal = getUnpaidTotal(ledger)
  const periodSettlements = ledger.settlements
  const filteredSettlements = periodSettlements.filter((settlement) => {
    if (settlementFilters.fromDate && settlement.date < settlementFilters.fromDate) return false
    if (settlementFilters.toDate && settlement.date > settlementFilters.toDate) return false
    if (settlementFilters.memberId && settlement.fromMemberId !== settlementFilters.memberId && settlement.toMemberId !== settlementFilters.memberId) return false
    return true
  })
  // NOTE(VI): Lý do: Giới hạn lịch sử trả tiền mặc định chỉ hiển thị tối đa 2 trang (30 khoản). Nếu muốn xem nhiều hơn thì dùng bộ lọc
  // Trước: Hiển thị toàn bộ tất cả các trang
  // Sau: Khi không có bộ lọc (mặc định), chỉ hiển thị tối đa 2 trang; khi có bộ lọc thì hiển thị toàn bộ trang phù hợp
  // Test: Danh sách trả tiền có trên 30 khoản -> chỉ lật được 2 trang; bấm Lọc theo ngày/thành viên -> lật được tất cả các trang của kết quả lọc
  const hasSettlementFilter = Boolean(settlementFilters.fromDate || settlementFilters.toDate || settlementFilters.memberId)
  const orderedSettlements = [...filteredSettlements].sort((a, b) => b.date.localeCompare(a.date) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || b.id.localeCompare(a.id))
  const displaySettlements = hasSettlementFilter ? orderedSettlements : orderedSettlements.slice(0, 30)
  const settlementPageCount = hasSettlementFilter
    ? Math.max(1, Math.ceil(orderedSettlements.length / 15))
    : Math.min(2, Math.max(1, Math.ceil(orderedSettlements.length / 15)))
  const safeSettlementPage = Math.min(settlementHistoryPage, settlementPageCount)
  const visibleSettlements = displaySettlements.slice((safeSettlementPage - 1) * 15, safeSettlementPage * 15)
  const thisMonth = ledger.expenses.filter((expense) => expense.date.slice(0, 7) === today().slice(0, 7)).reduce((sum, expense) => sum + expense.amount, 0)
  const [currentYear, currentMonth] = today().split('-').map(Number)
  // NOTE(VI): Lý do: Biểu đồ chi tiêu 6 tháng ưu tiên tính trực tiếp từ computedMonthlyTotals (khoản chi của sổ đang mở), tránh tình trạng hiện lên 1 chút rồi tự mất khi Supabase trả về view rỗng
  // Trước: total: (cachedMonthlyTotals ?? computedMonthlyTotals)[key] ?? 0 -> khi cachedMonthlyTotals là {} thì ?? không fallback, dẫn đến total = 0 và biểu đồ xẹp xuống 2px
  // Sau: total: computedMonthlyTotals[key] ?? (cachedMonthlyTotals?.[key] ?? 0) -> luôn hiển thị chính xác theo sổ đang mở và khớp 100% với số tiền "Chi tiêu tháng này"
  // Test: Mở app hoặc F5 -> Biểu đồ chi tiêu tháng này giữ nguyên cột cao đẹp, không bị chớp rồi mất
  const monthlyExpenseTotals = Array.from({ length: 6 }, (_, index) => {
    const monthDate = new Date(Date.UTC(currentYear, currentMonth - 1 - (5 - index), 1))
    const year = monthDate.getUTCFullYear()
    const month = monthDate.getUTCMonth() + 1
    const key = `${year}-${String(month).padStart(2, '0')}`
    const total = computedMonthlyTotals[key] ?? (cachedMonthlyTotals?.[key] ?? 0)
    return {
      key,
      label: `T${month}`,
      title: new Intl.DateTimeFormat('vi-VN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(monthDate),
      total,
      isCurrent: index === 5,
    }
  })
  const maxMonthlyExpense = Math.max(0, ...monthlyExpenseTotals.map((item) => item.total))
  // NOTE(VI): Lý do: Bổ sung 5 kỳ chốt sổ gần nhất và kỳ hiện tại cho dropdown bộ lọc theo kỳ
  // Trước: Chưa có lọc theo kỳ chốt sổ
  // Sau: Lọc ra kỳ mở (hiện tại) và tối đa 5 kỳ đã chốt sổ gần nhất
  // Test: Bấm nút Lọc trong Khoản chi -> thấy dropdown "Kỳ chốt sổ" với Kỳ hiện tại và các kỳ chốt gần nhất
  const openPeriod = ledger.periods.find((period) => period.status === 'open')
  const allClosedPeriods = ledger.periods
    .filter((period) => period.status !== 'open')
    .sort((a, b) => {
      const dateA = a.endDate ?? a.settledAt ?? a.startDate
      const dateB = b.endDate ?? b.settledAt ?? b.startDate
      return dateB.localeCompare(dateA) || b.startDate.localeCompare(a.startDate)
    })
  const lastClosedPeriod = allClosedPeriods[0]
  const closedPeriods = allClosedPeriods.slice(0, 5)

  // NOTE(VI): Lý do: Mặc định hiển thị lịch sử chi tiêu là các hóa đơn của kỳ hiện tại (chưa chốt sổ) và kỳ vừa mới chốt sổ (kỳ trước kỳ hiện tại); các hóa đơn của các kỳ cũ hơn sẽ được ẩn
  // Trước: Khi không chọn bộ lọc, hiển thị toàn bộ hóa đơn từ trước đến giờ
  // Sau: Mặc định chỉ hiển thị kỳ mở + kỳ vừa chốt gần nhất; nếu muốn xem các kỳ cũ thì chọn "Tất cả các kỳ" hoặc chọn kỳ cụ thể trong bộ lọc
  // Test: Vào Lịch sử chi tiêu -> chỉ thấy hóa đơn kỳ hiện tại và kỳ vừa chốt; hóa đơn kỳ cũ hơn bị ẩn; mở Lọc -> chọn "Tất cả các kỳ" sẽ thấy toàn bộ
  const filteredExpenses = ledger.expenses.filter((expense) => {
    // NOTE(VI): Lý do: Bổ sung ô tìm kiếm theo tên khoản chi vào bộ lọc theo yêu cầu người dùng (chỉ tìm trong trường title)
    // Trước: Không có tìm kiếm theo tên khoản chi
    // Sau: So khớp không phân biệt hoa thường tên khoản chi (expense.title), không tìm ở trường note hay người trả
    // Test: Gõ tên món (ví dụ 'Bộ ga', 'Ăn vặt') -> danh sách chỉ lọc các khoản có tên chứa từ khóa đó
    if (expenseFilters.keyword && expenseFilters.keyword.trim()) {
      const kw = expenseFilters.keyword.trim().toLowerCase()
      if (!expense.title.toLowerCase().includes(kw)) return false
    }
    if (expenseFilters.periodId === 'all') {
      // Hiển thị tất cả các kỳ, không lọc theo kỳ
    } else if (expenseFilters.periodId) {
      if (expense.periodId !== expenseFilters.periodId) {
        const isOpen = openPeriod && expenseFilters.periodId === openPeriod.id
        if (!isOpen || expense.periodId) return false
      }
    } else {
      // Mặc định: Chỉ hiển thị kỳ hiện tại (chưa chốt sổ) và kỳ vừa chốt sổ gần nhất
      const isOpenExpense = expense.periodId === openPeriod?.id || (!expense.periodId && Boolean(openPeriod))
      const isLastClosedExpense = Boolean(lastClosedPeriod && expense.periodId === lastClosedPeriod.id)
      if (openPeriod || lastClosedPeriod) {
        if (!isOpenExpense && !isLastClosedExpense) return false
      }
    }
    if (expenseFilters.fromDate && expense.date < expenseFilters.fromDate) return false
    if (expenseFilters.toDate && expense.date > expenseFilters.toDate) return false
    if (expenseFilters.category && expense.category !== expenseFilters.category) return false
    if (expenseFilters.payerId && expense.payerId !== expenseFilters.payerId) return false
    if (expenseFilters.memberId && expense.payerId !== expenseFilters.memberId && !expense.splits.some((split) => split.memberId === expenseFilters.memberId)) return false
    return true
  })
  const activeFilterCount = Object.values(expenseFilters).filter((v) => Boolean(typeof v === 'string' ? v.trim() : v)).length

  // NOTE(VI): Lý do: Logic in bill thông minh khi chưa chọn bộ lọc:
  // - Nếu có bộ lọc: in theo bộ lọc người dùng chọn
  // - Nếu chưa chọn bộ lọc:
  //   + Nếu kỳ hiện tại (chưa chốt sổ) có hóa đơn -> in kỳ hiện tại
  //   + Nếu kỳ hiện tại chưa có hóa đơn (vừa chốt sổ xong) -> in kỳ vừa chốt sổ gần nhất
  // - Tuyệt đối không dùng hook (useMemo) sau early return (if (!ledger) return ...) vì vi phạm Rules of Hooks của React làm app crash "Rendered more hooks than during the previous render"
  // Trước: useMemo(...) sau dòng if (!ledger) return
  // Sau: Tính toán thuần túy qua IIFE (plain computation) giống filteredExpenses, orderedSettlements
  // Test: Mở app -> app load bình thường không bị màn hình lỗi; bấm In bill in đúng kỳ theo logic
  const billData: { expenses: Expense[]; subtitle: string } = (() => {
    if (activeFilterCount > 0) {
      const descriptions: string[] = []
      if (expenseFilters.category) descriptions.push(`danh mục ${expenseFilters.category}`)
      if (expenseFilters.keyword.trim()) descriptions.push(`tên khoản chi ${expenseFilters.keyword.trim()}`)
      if (expenseFilters.fromDate || expenseFilters.toDate) {
        const dateRange = expenseFilters.fromDate && expenseFilters.toDate
          ? `từ ${formatDate(expenseFilters.fromDate)} đến ${formatDate(expenseFilters.toDate)}`
          : expenseFilters.fromDate
            ? `từ ngày ${formatDate(expenseFilters.fromDate)}`
            : `đến ngày ${formatDate(expenseFilters.toDate)}`
        descriptions.push(dateRange)
      }
      if (expenseFilters.periodId) {
        if (expenseFilters.periodId === 'all') {
          descriptions.push('toàn bộ các kỳ')
        } else {
          const found = ledger.periods.find((p) => p.id === expenseFilters.periodId)
          if (found) {
            descriptions.push(found.status === 'open'
              ? 'kỳ hiện tại'
              : found.endDate || found.settledAt
                ? `kỳ chốt sổ ngày ${formatDate(found.endDate ?? found.settledAt!)}`
                : `kỳ từ ${formatDate(found.startDate)}`)
          }
        }
      }
      if (expenseFilters.payerId) {
        const payer = allParticipants.find((member) => member.id === expenseFilters.payerId)
        if (payer) descriptions.push(`người trả ${participantDisplayName(payer, ledger)}`)
      }
      if (expenseFilters.memberId) {
        const participant = allParticipants.find((member) => member.id === expenseFilters.memberId)
        if (participant) descriptions.push(`có ${participantDisplayName(participant, ledger)} tham gia`)
      }
      const subtitle = descriptions.length
        ? `Các khoản chi theo bộ lọc: ${descriptions.join(', ')}`
        : 'Các khoản chi theo bộ lọc'
      // NOTE(VI): Lý do: Sắp xếp hóa đơn in bill theo đúng trình tự thời gian diễn ra thực tế (ngược lại chuẩn xác 100% với danh sách Lịch sử chi tiêu trên App).
      // Ngày: từ cũ đến mới (a.date -> b.date).
      // Trong ngày: khoản nào thêm trước/chi trước in trước, khoản nào thêm sau/chi sau in sau ((a.createdAt ?? a.updatedAt).localeCompare(b.createdAt ?? b.updatedAt)).
      // Trước: a.date.localeCompare(b.date) || a.title.localeCompare(b.title) -> trong ngày bị sắp xếp theo bảng chữ cái A-Z (Q, S, T, V, X...) làm đảo lộn trình tự
      // Sau: a.date.localeCompare(b.date) || (a.createdAt ?? a.updatedAt ?? '').localeCompare(b.createdAt ?? b.updatedAt ?? '')
      // Test: Mở in bill -> các khoản chi trong cùng một ngày được in theo đúng trình tự thời gian thêm (món nào chi trước lên trước, món chi sau nằm sau)
      return {
        expenses: [...filteredExpenses].sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt ?? a.updatedAt ?? '').localeCompare(b.createdAt ?? b.updatedAt ?? '') || a.id.localeCompare(b.id)),
        subtitle,
      }
    }
    const currentPeriodExpenses = ledger.expenses.filter((e) => e.periodId === openPeriod?.id || (!e.periodId && openPeriod))
    if (currentPeriodExpenses.length > 0) {
      return {
        expenses: [...currentPeriodExpenses].sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt ?? a.updatedAt ?? '').localeCompare(b.createdAt ?? b.updatedAt ?? '') || a.id.localeCompare(b.id)),
        subtitle: openPeriod ? `Kỳ hiện tại (từ ${formatDate(openPeriod.startDate)} đến nay)` : 'Kỳ hiện tại (chưa chốt sổ)',
      }
    }
    if (lastClosedPeriod) {
      const closedExpenses = ledger.expenses.filter((e) => e.periodId === lastClosedPeriod.id)
      const periodLabel = lastClosedPeriod.endDate
        ? `Kỳ vừa chốt sổ (${formatDate(lastClosedPeriod.startDate)} – ${formatDate(lastClosedPeriod.endDate)})`
        : `Kỳ vừa chốt sổ (từ ${formatDate(lastClosedPeriod.startDate)})`
      return {
        expenses: [...closedExpenses].sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt ?? a.updatedAt ?? '').localeCompare(b.createdAt ?? b.updatedAt ?? '') || a.id.localeCompare(b.id)),
        subtitle: periodLabel,
      }
    }
    return {
      expenses: [...filteredExpenses].sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt ?? a.updatedAt ?? '').localeCompare(b.createdAt ?? b.updatedAt ?? '') || a.id.localeCompare(b.id)),
      subtitle: 'Toàn bộ khoản chi',
    }
  })()

  async function saveExpense(expense: Expense, previous?: Expense) {
    if (!ledger) return
    try {
      const permanentMemberIds = new Set(ledger.members.map((member) => member.id))
      const splitMemberIds = expense.splits.filter((s) => s.amount > 0 && permanentMemberIds.has(s.memberId)).map((s) => s.memberId)
      if (splitMemberIds.length > 0) {
        localStorage.setItem('expense-split-member-ids', JSON.stringify(splitMemberIds))
      }
    } catch { /* ignore */ }
    let openPeriod = ledger.periods.find((period) => period.status === 'open')
    let nextPeriods = ledger.periods
    if (!openPeriod) {
      openPeriod = { id: makeId(), startDate: today(), endDate: null, status: 'open', settledAt: null }
      nextPeriods = [...ledger.periods, openPeriod]
    }
    const periodId = expense.periodId ?? openPeriod.id
    const nowIso = new Date().toISOString()
    // NOTE(VI): Lý do: Giữ nguyên vị trí khoản chi khi sửa (không bị nhảy lên đầu)
    // Khi thêm mới: tạo createdAt mới nhất -> tự động nằm trên đầu ngày đó
    // Khi sửa: giữ nguyên createdAt ban đầu -> vị trí tương đối giữa các khoản chi không bị thay đổi
    const createdAt = previous?.createdAt || previous?.updatedAt || expense.createdAt || nowIso
    const record: Expense = {
      ...expense,
      periodId,
      createdAt,
      updatedAt: nowIso,
    }
    const operation: Operation = { opId: makeId(), kind: 'expense_upsert', record, expectedUpdatedAt: previous?.updatedAt ?? null }
    await commitOperation(operation, (current) => ({
      ...current,
      periods: nextPeriods,
      expenses: previous ? current.expenses.map((item) => item.id === record.id ? record : item) : [record, ...current.expenses],
    }))
    setModal(null); setEditing(null)
    showToast(previous ? 'Đã lưu thay đổi khoản chi' : 'Thêm khoản chi thành công')
  }

  async function deleteExpense(expense: Expense) {
    if (!confirm(`Xóa khoản “${expense.title}”?`)) return
    const operation: Operation = { opId: makeId(), kind: 'expense_delete', recordId: expense.id, expectedUpdatedAt: expense.updatedAt }
    await commitOperation(operation, (current) => ({ ...current, expenses: current.expenses.filter((item) => item.id !== expense.id) }))
  }

  async function addPeriodGuest(name: string): Promise<PeriodGuest> {
    if (!ledger) throw new Error('Chưa tải được sổ chi tiêu.')
    const period = ledger.periods.find((item) => item.status === 'open')
    if (!period) throw new Error('Không có kỳ đang mở để thêm khách.')
    const normalizedName = name.trim()
    if (!normalizedName) throw new Error('Hãy nhập tên khách.')
    const existing = (ledger.periodGuests ?? []).find((guest) => guest.periodId === period.id && guest.name.trim().toLocaleLowerCase('vi-VN') === normalizedName.toLocaleLowerCase('vi-VN'))
    if (existing) return existing
    const guest: PeriodGuest = {
      id: makeId(), groupId: ledger.id, periodId: period.id, name: normalizedName,
      sortOrder: ledger.members.length + (ledger.periodGuests ?? []).filter((item) => item.periodId === period.id).length,
      active: true, isTemporary: true, createdAt: new Date().toISOString(),
    }
    const operation: Operation = { opId: makeId(), kind: 'period_guest_upsert', record: guest }
    await commitOperation(operation, (current) => ({ ...current, periodGuests: [...(current.periodGuests ?? []), guest] }))
    return guest
  }

  async function recordSettlement(fromMemberId: string, toMemberId: string, amount: number, periodId: string, fromType: 'member' | 'guest' = 'member', toType: 'member' | 'guest' = 'member') {
    const hasGuest = fromType === 'guest' || toType === 'guest'
    const settlement: Settlement = { id: makeId(), fromMemberId, toMemberId, fromType, toType, storage: hasGuest ? 'guest' : undefined, amount, date: today(), note: '', periodId, updatedAt: new Date().toISOString() }
    await commitOperation({ opId: makeId(), kind: 'settlement_upsert', record: settlement }, (current) =>
      markClosedPeriodsSettled({ ...current, settlements: [settlement, ...current.settlements] }))
    setSettlementHistoryPage(1)
    showToast('Ghi nhận chuyển tiền thành công')
  }

  function requestSettlementConfirmation(fromMemberId: string, toMemberId: string, amount: number, periodId: string, fromType: 'member' | 'guest' = 'member', toType: 'member' | 'guest' = 'member') {
    setPendingSettlement({ fromMemberId, toMemberId, fromType, toType, amount, periodId })
    setModal('confirm_settlement')
  }

  async function confirmPendingSettlement(actualAmount?: number) {
    if (!pendingSettlement) return
    const finalAmount = actualAmount && actualAmount > 0 ? actualAmount : pendingSettlement.amount
    await recordSettlement(pendingSettlement.fromMemberId, pendingSettlement.toMemberId, finalAmount, pendingSettlement.periodId, pendingSettlement.fromType, pendingSettlement.toType)
    setPendingSettlement(null); setModal(null)
  }

  async function confirmDeleteSettlement() {
    if (!pendingSettlementDelete) return
    const settlementId = pendingSettlementDelete.id
    await commitOperation({ opId: makeId(), kind: 'settlement_delete', recordId: settlementId, storage: pendingSettlementDelete.storage }, (current) => ({
      ...current,
      settlements: current.settlements.filter((settlement) => settlement.id !== settlementId),
    }))
    setPendingSettlementDelete(null)
    setSettlementHistoryPage(1)
  }

  // NOTE(VI): Lý do:
  // 1. Kỳ mới bắt đầu ngay hôm nay (endDate = today()) để nếu trong ngày có chi tiêu tiếp theo thì tự động thuộc kỳ mới và có thể chốt tiếp nhiều lần trong cùng ngày.
  // 2. Trước khi thực hiện Chốt sổ, tự động đồng bộ và kéo dữ liệu mới nhất từ Cloud về kiểm tra: nếu phát hiện có khoản chi/trả tiền mới của người khác vừa thêm trên mạng mà máy chưa tải về, lập tức cập nhật lại sổ + số dư và dừng việc chốt sổ để người dùng kiểm tra lại con số chính xác trước khi chốt.
  // Trước: Bấm Chốt sổ là khóa kỳ ngay trên dữ liệu local hiện tại, có thể sót khoản chi mới của thành viên khác vừa nhập trên mạng
  // Sau: Kiểm tra dữ liệu Cloud mới nhất trước khi chốt; nếu có thay đổi từ máy khác thì cập nhật số dư mới và thông báo cho người dùng kiểm tra lại
  // Test: Máy A thêm khoản chi mới -> Máy B đang mở sẵn bấm Chốt sổ -> Máy B tự kéo khoản chi của máy A về, cập nhật lại số dư và báo "Đã cập nhật khoản chi mới từ mạng, vui lòng kiểm tra trước khi chốt sổ"
  async function closeCurrentPeriod() {
    if (!ledger || !selectedPeriod || selectedPeriod.status !== 'open') return

    if (isCloudConfigured && isOnline) {
      try {
        await processQueue()
        const remote = await fetchCloudLedger()
        const remainingQueue = await readQueue()
        const merged = remainingQueue.length ? applyPendingOperations(remote, remainingQueue) : remote
        const latestLedger = normalizeLedger(merged)

        const currentExpenseSig = ledger.expenses
          .map((e) => `${e.id}:${e.amount}:${e.updatedAt ?? ''}:${e.periodId ?? ''}`)
          .sort()
          .join('|')
        const latestExpenseSig = latestLedger.expenses
          .map((e) => `${e.id}:${e.amount}:${e.updatedAt ?? ''}:${e.periodId ?? ''}`)
          .sort()
          .join('|')
        const currentSettlementSig = ledger.settlements
          .map((s) => `${s.id}:${s.amount}:${s.updatedAt ?? ''}:${s.periodId ?? ''}`)
          .sort()
          .join('|')
        const latestSettlementSig = latestLedger.settlements
          .map((s) => `${s.id}:${s.amount}:${s.updatedAt ?? ''}:${s.periodId ?? ''}`)
          .sort()
          .join('|')
        const latestOpenPeriod = latestLedger.periods.find((p) => p.status === 'open')

        if (
          currentExpenseSig !== latestExpenseSig ||
          currentSettlementSig !== latestSettlementSig ||
          latestOpenPeriod?.id !== selectedPeriod.id
        ) {
          setLedger(latestLedger)
          await writeLedger(latestLedger)
          await refreshMonthlyTotals()
          setShowClosePeriodConfirm(false)
          if (latestOpenPeriod?.id !== selectedPeriod.id) {
            setSyncNotice('Kỳ chi tiêu này vừa được chốt trên một thiết bị khác. Dữ liệu mới nhất đã được cập nhật.')
            showToast('Kỳ này đã được chốt từ thiết bị khác')
          } else {
            setSyncNotice('Phát hiện khoản chi mới vừa được cập nhật từ mạng. Vui lòng kiểm tra lại số dư và gợi ý chuyển tiền trước khi chốt sổ.')
            showToast('Đã cập nhật khoản chi mới từ mạng')
          }
          return
        }
      } catch {
        // Nếu mạng chập chờn không kiểm tra được, tiếp tục xử lý theo hàng đợi offline
      }
    }

    const endDate = today()
    const nextPeriod: SettlementPeriod = { id: makeId(), startDate: endDate, endDate: null, status: 'open', settledAt: null }
    const operation: Operation = { opId: makeId(), kind: 'period_close', periodId: selectedPeriod.id, endDate, nextPeriod }
    await commitOperation(operation, (current) => ({
      ...current,
      periods: [...current.periods.map((period) => period.id === selectedPeriod.id ? { ...period, endDate, status: 'settled' as const, settledAt: endDate } : period), nextPeriod],
      expenses: current.expenses.map((expense) => expense.periodId === selectedPeriod.id && expense.date > endDate ? { ...expense, periodId: nextPeriod.id } : expense),
      settlements: current.settlements.map((settlement) => settlement.periodId === selectedPeriod.id && settlement.date > endDate ? { ...settlement, periodId: nextPeriod.id } : settlement),
    }))
    setShowClosePeriodConfirm(false)
    showToast('Chốt sổ thành công')
  }



  async function updateMembers(members: Member[], groupName?: string, ownerAvatarUrl?: string | null) {
    if (!ledger) return
    const nextName = groupName !== undefined ? (groupName.trim() || ledger.name) : ledger.name; const nextOwnerAvatar = ownerAvatarUrl !== undefined ? ownerAvatarUrl : ledger.ownerAvatarUrl; const updated: Ledger = { ...ledger, name: nextName, members, ownerAvatarUrl: nextOwnerAvatar }
    setLedger(updated); await writeLedger(updated)
    setUserLedgers((prev) => prev.map((item) => item.id === updated.id ? { ...item, name: updated.name } : item))
    let operationId: string | null = null
    if (isCloudConfigured) {
      operationId = makeId()
      await queueOperation({ opId: operationId, kind: 'members_update', groupName: updated.name, members, ownerAvatarUrl: updated.ownerAvatarUrl, groupId: updated.id })
    }
    if (isCloudConfigured && isOnline && session) {
      lastSyncErrorRef.current = ''
      const syncSucceeded = await processQueue()
      const stillPending = (await readQueue()).some((operation) => operation.opId === operationId)
      if (!syncSucceeded || stillPending) {
        const detail = lastSyncErrorRef.current
        throw new Error(detail
          ? `Không đồng bộ được lên Supabase: ${detail}`
          : 'Thông tin vẫn nằm trên thiết bị nhưng chưa đồng bộ lên Supabase. Vui lòng thử Lưu lại.')
      }
    }
    setPendingCount((await readQueue()).length)
    if (isCloudConfigured && !isOnline) setSyncNotice('Tên đã lưu trên thiết bị. Sẽ đồng bộ khi có mạng.')
  }

  // NOTE(VI): Lý do: Chuyển đổi giữa các sổ chi tiêu (sổ của tôi và sổ được mời) và lưu sổ đang chọn vào localStorage
  // Trước: Không có tính năng chuyển sổ
  // Sau: Ghi activeLedgerId vào localStorage, gọi hydrate nạp sổ mới, đóng modal và báo toast
  // Test: Bấm chọn sổ khác trong popup Tài khoản -> chuyển sang sổ mới ngay
  async function switchLedger(targetId: string) {
    try {
      localStorage.setItem('chia-tien-active-ledger-id', targetId)
      setActiveLedgerId(targetId)
      await hydrate(true, targetId)
      setShowAccount(false)
      showToast('Đã chuyển sang sổ: ' + (userLedgers.find((l) => l.id === targetId)?.name || 'Sổ mới'))
    } catch (err: any) {
      alert(err?.message || 'Không thể chuyển sổ')
    }
  }

  // NOTE(VI): Lý do: Tạo mã UUID mới cho sổ chi tiêu (dùng async function thông thường, tuyệt đối không dùng useCallback để tránh vi phạm Rules of Hooks sau early return)
  // Trước: Dùng useCallback sau early return -> gây crash "Rendered more hooks than during the previous render"
  // Sau: Dùng plain async function handleRegenerateShareCode, hỗ trợ targetGroupId
  // Test: Mở app ở chế độ chưa đăng nhập / đăng nhập -> không còn bị lỗi "Rendered more hooks than during the previous render", app mở trơn tru
  async function handleRegenerateShareCode(targetGroupId?: string): Promise<string | void> {
    const gId = targetGroupId || ledger?.id
    if (!gId) return
    if (!isOnline) {
      showToast('Cần có kết nối internet để đổi mã mới.')
      return
    }
    let newCode: string = makeId()
    if (isCloudConfigured) {
      newCode = await regenerateShareCode(gId)
    }
    if (ledger && gId === ledger.id) {
      const updated: Ledger = { ...ledger, shareCode: newCode }
      setLedger(updated)
      await writeLedger(updated)
    }
    setUserLedgers((prev) => prev.map((item) => item.id === gId ? { ...item, shareCode: newCode } : item))
    showToast('Đã tạo mã UUID mới thành công!')
    return newCode
  }

  return <><div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Wallet /></div><div><strong>chia tiền</strong><span>đi chơi cùng nhau</span></div></div>
      <div
        className="trip-selector"
        onClick={() => { if (userLedgers.length > 1 || ledger.id === 'uncreated-personal-ledger') setShowAccount(true) }}
        style={{ cursor: (userLedgers.length > 1 || ledger.id === 'uncreated-personal-ledger') ? 'pointer' : 'default' }}
      >
        <div className="trip-icon">{ledger.id === 'uncreated-personal-ledger' ? '✳' : ledger.isOwner === false ? '👥' : '✳'}</div>
        <div className="trip-copy">
          <span>{ledger.id === 'uncreated-personal-ledger' ? 'CHƯA TẠO SỔ' : ledger.isOwner === false ? 'SỔ ĐƯỢC MỜI' : 'SỔ CHI TIÊU'}</span>
          <strong>{ledger.name}</strong>
        </div>
        {userLedgers.length > 1 && <ChevronDown size={15} />}
      </div>
      <div className="nav-label">MENU</div><nav><button className="nav-item active"><ReceiptText size={18} strokeWidth={1.9} /><span>Sổ chi tiêu</span></button></nav>
      <div className="sidebar-bottom"><button className="help-card" onClick={() => setSyncNotice('Thêm khoản chi, chọn người trả và chia phần cho các thành viên. Số dư được cập nhật tự động.')}><span className="help-icon"><CircleHelp size={16} /></span><span><strong>Cần trợ giúp?</strong><small>Cách chia tiền hoạt động</small></span><ArrowUpRight size={14} /></button></div>
    </aside>

    <main className="main-area">
      <header className="topbar">
        {/* NOTE(VI): Lý do: Hiển thị tên sổ chi tiêu và gắn nhãn phân biệt sổ tự tạo vs sổ được mời; click mở danh sách sổ nếu có nhiều sổ
            Trước: Tiêu đề tĩnh SỔ CHI TIÊU NHÓM
            Sau: Hiển thị tên sổ thực tế, có nhãn "Được mời" nếu là thành viên, click mở modal Tài khoản để chuyển sổ
            Test: Mở sổ được mời -> Thấy nhãn 👥 Được mời kèm tên thành viên của mình */}
        {/* NOTE(VI): Lý do: Bỏ toàn bộ sự kiện click khi bấm vào tên app và tên người dùng theo yêu cầu người dùng
            Trước: Bấm vào tên app thì mở modal Tài khoản, bấm vào tên người dùng (Không tài khoản) thì mở popup đổi thành viên
            Sau: Bỏ onClick, cursor: default, bấm vào tiêu đề app và tên người dùng hoàn toàn không có hiện tượng gì xảy ra
            Test: Bấm vào tên sổ và tên người dùng ở header topbar -> Không có popup hay sự kiện nào mở lên */}
        <div className="app-wordmark">
          <span className="wordmark-icon"><Wallet size={18} /></span>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
              <strong>{ledger.name || 'Sổ chi tiêu'}</strong>
            </div>
            {ledger.id === 'uncreated-personal-ledger' ? (
              <span style={{ fontSize: '10px', color: '#9ca3af', fontWeight: 600 }}>
                Chưa tạo nhóm
              </span>
            ) : (!userEmail && (ledger.isGuest || !ledger.currentUserEmail)) ? (
              <span
                style={{ fontSize: '10px', color: '#257b5c', fontWeight: 600 }}
              >
                👤 {(ledger.members.find((m) => m.id === ledger.currentMemberId)?.name || (typeof window !== 'undefined' ? localStorage.getItem(`chia-tien-guest-member-name-${ledger.id}`) || localStorage.getItem('chia-tien-guest-member-name') : null) || 'Khách')} (Không tài khoản)
              </span>
            ) : ledger.isOwner === false ? (
              <span style={{ fontSize: '10px', color: '#166534', fontWeight: 600 }}>
                👥 Được mời {ledger.currentUserEmail ? `(${ledger.members.find(m => m.id === ledger.currentMemberId)?.name || ledger.currentUserEmail})` : ''}
              </span>
            ) : null}
          </div>
        </div>
        <div className="top-actions">
          {(!isOnline || syncing || pendingCount > 0 || showSavedStatus) && <div className={`sync-status ${isOnline ? 'online' : 'offline'}`} title={!isOnline ? 'Đang offline' : syncing ? 'Đang đồng bộ' : pendingCount ? `${pendingCount} thay đổi chờ đồng bộ` : 'Đã đồng bộ'}>{isOnline ? <Cloud size={15} /> : <CloudOff size={15} />}<span>{!isOnline ? 'Offline' : syncing ? 'Đang lưu' : pendingCount ? `${pendingCount} chờ` : 'Đã lưu'}</span></div>}
          {/* NOTE(VI): Lý do: Hiển thị avatar của thành viên đã chọn khi người dùng vào bằng UUID (khách chưa có tài khoản) theo yêu cầu người dùng
              Trước: Luôn hiển thị avatar của chủ sổ (ownerAvatarUrl) hoặc icon UserRound
              Sau: Nếu là khách (chưa đăng nhập email), hiển thị avatar/tên viết tắt của thành viên mà người đó đã chọn lúc vào sổ
              Test: Khách vào bằng UUID và chọn Kha -> Nút tài khoản ở góc trên cùng bên phải hiển thị ngay avatar của Kha */}
          {(() => {
            const guestMember = (!userEmail && ledger)
              ? ledger.members.find((m) => m.id === ledger.currentMemberId)
                || (typeof window !== 'undefined'
                    ? ledger.members.find((m) => m.id === (localStorage.getItem(`chia-tien-guest-member-id-${ledger.id}`) || localStorage.getItem('chia-tien-guest-member-id')))
                      || ledger.members.find((m) => m.name === (localStorage.getItem(`chia-tien-guest-member-name-${ledger.id}`) || localStorage.getItem('chia-tien-guest-member-name')))
                    : undefined)
              : undefined

            const guestIdx = guestMember ? ledger.members.indexOf(guestMember) : -1
            const avatarUrl = guestMember ? guestMember.avatarUrl : ledger.ownerAvatarUrl
            const fallbackText = guestMember ? (guestMember.name.trim().charAt(0) || '?').toUpperCase() : null
            const fallbackBg = guestMember ? memberColor(guestIdx >= 0 ? guestIdx : 0) : null

            return (
              <button
                className="account-button"
                title="Tài khoản"
                aria-label="Mở thông tin tài khoản"
                aria-expanded={showAccount}
                onClick={() => setShowAccount(true)}
              >
                <AccountAvatar
                  avatarUrl={avatarUrl}
                  fallbackText={fallbackText}
                  fallbackBg={fallbackBg}
                  size={16}
                />
              </button>
            )
          })()}
        </div>
      </header>
      <div className="content">
        {syncNotice && <div className={`sync-banner ${conflictOperation ? 'conflict-banner' : ''}`}><span>{syncNotice}</span>{conflictOperation && <div className="conflict-actions"><button onClick={() => void resolveConflict(false)}>Dùng bản mới</button><button onClick={() => void resolveConflict(true)}>Áp dụng thay đổi của tôi</button></div>}{!conflictOperation && pendingCount > 0 && <div className="sync-banner-actions"><button className="sync-retry" disabled={syncing || !isOnline} onClick={() => void processQueue()}>{syncing ? 'Đang thử...' : 'Thử đồng bộ lại'}</button><button className="sync-retry discard-queue-btn" disabled={syncing} title="Bỏ qua thao tác bị kẹt và tải lại từ máy chủ" onClick={() => void discardPendingQueue()}>Bỏ qua</button></div>}{!conflictOperation && <button aria-label="Đóng thông báo" onClick={() => setSyncNotice('')}><X size={15} /></button>}</div>}
        {!isCloudConfigured && <div className="local-banner"><CloudOff size={15} /><span>Đang dùng chế độ trên thiết bị. Kết nối Supabase để đồng bộ sổ giữa các máy.</span><button onClick={() => setSyncNotice('Sao chép .env.example thành .env.local, thêm URL và anon key trong Supabase, rồi chạy lại ứng dụng.')}>Cấu hình</button></div>}
        {/* NOTE(VI): Lý do: Bỏ text tiêu đề "Khoản chi" theo yêu cầu người dùng
            Trước: Có <div className="page-heading"><div><h1>Khoản chi</h1></div></div>
            Sau: Bỏ heading, vào thẳng các card tổng quan
            Test: Xem trang Khoản chi -> Tiêu đề to "Khoản chi" đã biến mất, giao diện thoáng và gọn */}
        <section className="summary-grid expense-summary-grid">
            <article className="summary-card total-card"><div className="card-watermark" aria-hidden="true">₫</div><div className="summary-top"><span>Tổng chi chưa thanh toán</span><span className="summary-icon green"><Wallet size={17} /></span></div><strong>{money(unpaidTotal)}</strong></article>
            <article className="summary-card"><div className="summary-top"><span>Chi tiêu tháng này</span></div><strong>{money(thisMonth)}</strong><div ref={monthlyChartRef} className="monthly-chart" aria-label="Chi tiêu theo tháng trong 6 tháng gần nhất"><div className="mini-bars">{monthlyExpenseTotals.map((item) => {
              const barHeight = maxMonthlyExpense ? item.total / maxMonthlyExpense * 92 : 0
              return <button key={item.key} type="button" className={`month-bar ${item.isCurrent ? 'current-month' : ''} ${item.total === 0 ? 'no-data' : ''} ${selectedChartMonth === item.key ? 'selected-month' : ''}`} title={`${item.title}: ${money(item.total)}`} aria-label={`${item.title}: ${money(item.total)}`} aria-pressed={selectedChartMonth === item.key} onClick={() => setSelectedChartMonth(item.key)}><i style={{ height: `${barHeight}%` }} />{selectedChartMonth === item.key && <><b style={{ bottom: `calc(${barHeight}% + 3px)` }}>{new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(item.total / 1000)}k</b><small>{item.label}</small></>}</button>
            })}</div></div></article>
          </section>
          {/* NOTE(VI): Lý do: Bỏ text "Các khoản chi được ghi lại theo ngày", giữ nút In bill & Lọc cùng hàng không xuống dòng, căn thẳng hàng với tiêu đề
              Trước: Có p phụ đề; nút bị co rớt chữ Lọc xuống dòng; tiêu đề bọc trong div thừa gây lệch hàng
              Sau: Tiêu đề h2 trực tiếp trong panel-heading với align-items: center; nút có thẻ span và white-space: nowrap
              Test: Xem phần Lịch sử chi tiêu -> Tiêu đề gọn gàng, căn thẳng hàng ngang tuyệt đối với 2 nút In bill và Lọc */}
          <CurrentMoneyOverview members={calculationMembers} balances={balances} ledger={ledger} />

          {/* NOTE(VI): Lý do: Phân quyền - Chỉ chủ sổ mới được click vào kỳ chi tiêu hiện tại để mở chức năng chốt sổ
              Trước: Bất kỳ ai vào sổ đều click được vào kỳ hiện tại và bấm chốt sổ
              Sau: Nếu là tài khoản được mời (ledger.isOwner === false): khóa click, con trỏ mặc định (default), ẩn hoàn toàn nút Chốt sổ; chỉ chủ sổ (isOwner !== false) mới mở được
              Test: Đăng nhập tài khoản được mời -> Thấy khung Kỳ hiện tại là chữ tĩnh, không có nút Chốt sổ, bấm vào không có phản hồi */}
          <section
            className="panel period-accordion-panel"
            style={{ cursor: (ledger.isOwner !== false && ledger.id !== 'uncreated-personal-ledger') ? 'pointer' : 'default' }}
            onClick={() => {
              if (ledger.isOwner === false || ledger.id === 'uncreated-personal-ledger') return
              setShowSettlementSection((open) => {
                const next = !open
                if (next && isCloudConfigured && isOnline) {
                  void hydrate(true)
                }
                return next
              })
            }}
          >
            <div className="period-accordion-header">
              <div className="period-current">
                <h2>Kỳ chi tiêu hiện tại</h2>
                <span>Từ ngày <b>{selectedPeriod ? formatDate(selectedPeriod.startDate) : '—'}</b> đến nay</span>
              </div>
              {ledger.isOwner !== false && ledger.id !== 'uncreated-personal-ledger' && (
                <div className="period-accordion-action" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <button
                    type="button"
                    className={`filter-button ${showSettlementSection ? 'active' : ''}`}
                    aria-expanded={showSettlementSection}
                    style={{ pointerEvents: 'none' }}
                  >
                    <ChevronDown
                      size={14}
                      style={{
                        transform: showSettlementSection ? 'rotate(180deg)' : 'none',
                        transition: 'transform 0.2s ease',
                      }}
                    />
                    <span>{showSettlementSection ? 'Thu gọn' : 'Chốt sổ'}</span>
                  </button>
                </div>
              )}
            </div>

            {ledger.isOwner !== false && ledger.id !== 'uncreated-personal-ledger' && showSettlementSection && (
              <div className="settlement-expanded-container">
                {/* 1. Thông báo & nút chốt sổ */}
                <div
                  className="settlement-notice-box"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="settlement-notice-text">
                    <Info size={17} style={{ color: '#287b5d', flexShrink: 0, marginTop: '2px' }} />
                    {/* NOTE(VI): Lý do: Đổi lời nhắc chốt sổ theo yêu cầu người dùng
                    Trước: "Phải bấm chốt sổ để chốt kỳ tính toán này trước khi báo thanh toán cho các thành viên."
                    Sau: "Chỉ bấm chốt sổ sau khi đã xác nhận bill chính xác với các thành viên."
                    Test: Mở phần Quyết toán -> Kiểm tra hộp thông báo trước nút Chốt sổ kỳ này */}
                    <span>Chỉ bấm chốt sổ sau khi đã xác nhận bill chính xác với các thành viên.</span>
                  </div>
                  {selectedPeriod?.status === 'open' && (
                    <button
                      type="button"
                      className="button primary"
                      style={{ height: '36px', fontSize: '13px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px', width: '100%', borderRadius: '8px' }}
                      onClick={() => {
                        if (isCloudConfigured && isOnline) {
                          void hydrate(true)
                        }
                        setShowClosePeriodConfirm(true)
                      }}
                    >
                      <LockKeyhole size={15} />
                      <span>Chốt sổ kỳ này</span>
                    </button>
                  )}
                </div>

                {/* 2. Gợi ý chuyển tiền */}
                <div onClick={(e) => e.stopPropagation()}>
                  <SettlementSuggestionsPanel
                    inline
                    ledger={ledger}
                    groupName={ledger.name}
                    suggestions={suggestions}
                    members={allParticipants}
                    onRecord={(from, to, amount, fromType, toType) => requestSettlementConfirmation(from, to, amount, ledger.periods.find((period) => period.status === 'open')?.id ?? '', fromType, toType)}
                  />
                </div>

                {/* 3. Nút xem Lịch sử chuyển tiền */}
                <div onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="button secondary"
                    style={{ height: '36px', fontSize: '13px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '7px', width: '100%', background: '#fff', border: '1px solid #e0e4dd', borderRadius: '8px' }}
                    onClick={() => setShowSettlementHistoryModal(true)}
                  >
                    <History size={15} />
                    <span>Lịch sử trả tiền {orderedSettlements.length > 0 ? `(${orderedSettlements.length})` : ''}</span>
                  </button>
                </div>
              </div>
            )}
          </section>

          <section className="panel full-panel">
            <div className="panel-heading"><h2>Lịch sử chi tiêu</h2><div className="expense-panel-actions"><button type="button" className="filter-button" onClick={() => setShowBillModal(true)}><Printer size={14} /><span>In bill</span></button><button type="button" className={`filter-button ${showExpenseFilters ? 'active' : ''}`} aria-expanded={showExpenseFilters} onClick={() => setShowExpenseFilters((open) => !open)}><Filter size={14} /><span>Lọc</span>{activeFilterCount > 0 && <span className="filter-badge">{activeFilterCount}</span>}</button></div></div>
            {showExpenseFilters && <div className="expense-filters"><div className="expense-filter-fields">
              {/* NOTE(VI): Lý do: Bổ sung ô tìm kiếm tên khoản chi và cập nhật định dạng các tùy chọn kỳ chốt sổ theo yêu cầu người dùng
                  Trước: Không có tìm kiếm theo tên; Kỳ hiện tại có thời gian trong ngoặc; Kỳ vừa chốt có chữ 'Kỳ vừa chốt: ' và '(Đã chốt)'
                  Sau: Thêm ô 'Tìm theo tên khoản chi' (chỉ tìm trong trường title); 'Kỳ hiện tại' gọn gàng; Các kỳ đã chốt hiển thị trực tiếp khoảng thời gian 'startDate – endDate'
                  Test: Mở bộ lọc -> Gõ tên khoản chi -> lọc chính xác; Mở dropdown kỳ chốt sổ -> Thấy 'Kỳ hiện tại' và các khoảng thời gian rõ ràng, tinh tế */}
              <label>Tìm theo tên khoản chi
                <input
                  type="text"
                  placeholder="Nhập tên khoản chi..."
                  value={expenseFilters.keyword}
                  onChange={(event) => setExpenseFilters({ ...expenseFilters, keyword: event.target.value })}
                />
              </label>
              <label>Danh mục<select value={expenseFilters.category} onChange={(event) => setExpenseFilters({ ...expenseFilters, category: event.target.value })}><option value="">Tất cả danh mục</option>{categories.map((category) => <option key={category} value={category}>{category}</option>)}</select></label>
              <label style={{ gridColumn: 'span 2' }}>Kỳ chốt sổ
                <select value={expenseFilters.periodId} onChange={(event) => setExpenseFilters({ ...expenseFilters, periodId: event.target.value })}>
                  <option value="">Kỳ hiện tại & kỳ vừa chốt (mặc định)</option>
                  <option value="all">Tất cả các kỳ</option>
                  {openPeriod && <option value={openPeriod.id}>Kỳ hiện tại</option>}
                  {closedPeriods.map((period) => (
                    <option key={period.id} value={period.id}>
                      {period.endDate || period.settledAt ? formatDate(period.endDate ?? period.settledAt!) : `Từ ${formatDate(period.startDate)}`}
                    </option>
                  ))}
                </select>
              </label>
              <label>Từ ngày<input type="date" value={expenseFilters.fromDate} onChange={(event) => setExpenseFilters({ ...expenseFilters, fromDate: event.target.value })} /></label>
              <label>Đến ngày<input type="date" value={expenseFilters.toDate} onChange={(event) => setExpenseFilters({ ...expenseFilters, toDate: event.target.value })} /></label>
              <label>Người trả<select value={expenseFilters.payerId} onChange={(event) => setExpenseFilters({ ...expenseFilters, payerId: event.target.value })}><option value="">Tất cả người trả</option>{allParticipants.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label>
              <label>Thành viên<select value={expenseFilters.memberId} onChange={(event) => setExpenseFilters({ ...expenseFilters, memberId: event.target.value })}><option value="">Tất cả thành viên</option>{allParticipants.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label>
            </div><div className="filters-footer"><span>{filteredExpenses.length} khoản phù hợp</span><button disabled={activeFilterCount === 0} onClick={() => setExpenseFilters({ keyword: '', fromDate: '', toDate: '', category: '', memberId: '', periodId: '', payerId: '' })}>Xóa bộ lọc</button></div></div>}
            {/* NOTE(VI): Lý do: Giữ nguyên quy tắc khi thêm mới (khoản thêm mới đưa lên đầu ngày/ngày mới), nhưng khi sửa khoản chi thì giữ nguyên vị trí cũ không đưa lên đầu theo yêu cầu người dùng
                Trước: Sắp xếp theo b.updatedAt -> khi sửa khoản chi thì updatedAt đổi mới nhất, làm khoản đó nhảy lên đầu danh sách
                Sau: Sắp xếp theo b.date desc rồi đến (b.createdAt ?? b.updatedAt ?? '') desc -> khi thêm mới có createdAt mới nhất nên vẫn lên đầu; khi sửa thì createdAt giữ nguyên vị trí ban đầu không bị nhảy
                Test: Thêm khoản chi mới -> hiển thị trên cùng; bấm Sửa 1 khoản chi ở giữa danh sách và Lưu -> khoản chi vẫn đứng yên đúng vị trí đó */}
            <ExpenseList key={JSON.stringify(expenseFilters)} expenses={[...filteredExpenses].sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt ?? b.updatedAt ?? '').localeCompare(a.createdAt ?? a.updatedAt ?? '') || b.id.localeCompare(a.id))} members={allParticipants} periods={ledger.periods} onEdit={(expense) => { setEditing(expense); setModal('expense') }} onDelete={(expense) => void deleteExpense(expense)} onView={(expense) => setViewingExpense(expense)} emptyText={activeFilterCount ? 'Không tìm thấy khoản chi phù hợp với bộ lọc.' : (ledger.expenses.length ? 'Chưa có khoản chi nào trong kỳ này và kỳ vừa chốt.' : 'Chưa có khoản chi nào. Thêm khoản chi đầu tiên nhé.')} />
          </section>

      </div>
    </main>

    {modal === 'expense' && (
      <ExpenseModal
        members={activeMembers}
        periodGuests={(ledger.periodGuests ?? []).filter((guest) => guest.periodId === (editing?.periodId ?? openPeriod?.id))}
        canAddGuest={!editing || editing.periodId === openPeriod?.id}
        initial={editing}
        lastExpenseMemberIds={[...ledger.expenses]
          .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || b.date.localeCompare(a.date))[0]
          ?.splits.filter((s) => s.amount > 0)
          .map((s) => s.memberId)}
        minDate={ledger.periods.find((period) => period.id === (editing?.periodId ?? ledger.periods.find((item) => item.status === 'open')?.id))?.startDate}
        onAddGuest={addPeriodGuest}
        onClose={() => { setModal(null); setEditing(null) }}
        onSave={(expense) => void saveExpense(expense, editing ?? undefined)}
      />
    )}
    {modal === 'confirm_settlement' && pendingSettlement && <ConfirmSettlementModal from={allParticipants.find((member) => member.id === pendingSettlement.fromMemberId)?.name ?? 'Thành viên'} to={allParticipants.find((member) => member.id === pendingSettlement.toMemberId)?.name ?? 'Thành viên'} amount={pendingSettlement.amount} onClose={() => { setPendingSettlement(null); setModal(null) }} onConfirm={confirmPendingSettlement} />}
    {pendingSettlementDelete && <ConfirmDeleteSettlementModal from={allParticipants.find((member) => member.id === pendingSettlementDelete.fromMemberId)?.name ?? 'Thành viên'} to={allParticipants.find((member) => member.id === pendingSettlementDelete.toMemberId)?.name ?? 'Thành viên'} amount={pendingSettlementDelete.amount} onClose={() => setPendingSettlementDelete(null)} onConfirm={confirmDeleteSettlement} />}
    {showClosePeriodConfirm && selectedPeriod && (
      <ConfirmClosePeriodModal
        startDate={selectedPeriod.startDate}
        endDate={today()}
        onClose={() => setShowClosePeriodConfirm(false)}
        onConfirm={closeCurrentPeriod}
      />
    )}
    {showBillModal && <BillModal groupName={ledger.name} expenses={billData.expenses} members={allParticipants} subtitle={billData.subtitle} ledger={ledger} includePriorBalances={activeFilterCount === 0} onClose={() => setShowBillModal(false)} showToast={showToast} />}
    {viewingExpense && (
      <ExpenseDetailModal
        expense={viewingExpense}
        members={allParticipants}
        periods={ledger.periods}
        onClose={() => setViewingExpense(null)}
      />
    )}
    {pendingGuestLedger && (
      <SelectGuestMemberModal
        ledger={pendingGuestLedger}
        onSelect={(member) => void confirmJoinGuest(member)}
        onClose={() => setPendingGuestLedger(null)}
      />
    )}
    {showAccount && <AccountModal
      email={userEmail}
      cloudEnabled={isCloudConfigured}
      groupName={ledger.name}
      ownerAvatarUrl={ledger.ownerAvatarUrl}
      members={ledger.members}
      currentMemberId={ledger.currentMemberId}
      isOwner={ledger.isOwner !== false}
      userLedgers={userLedgers}
      activeLedgerId={activeLedgerId ?? ledger.id}
      shareCode={ledger.shareCode || ledger.id}
      onRegenerateShareCode={handleRegenerateShareCode}
      onRefreshLedgers={async (loggedEmail) => {
        await hydrate(true, undefined, loggedEmail)
      }}
      focusRename={accountFocusRename}
      onShowToast={showToast}
      onClose={() => {
        setShowAccount(false)
        setAccountFocusRename(false)
      }}
      onUpdateGroupName={async (newName) => {
        await updateMembers(ledger.members, newName)
        showToast('Đã đổi tên sổ chi tiêu thành công')
      }}
      onSwitchLedger={switchLedger}
      onAddMember={async (name, memberEmail) => {
        const newMember: Member = {
          id: makeId(),
          name,
          sortOrder: Math.max(-1, ...ledger.members.map((member) => member.sortOrder)) + 1,
          active: true,
          email: memberEmail ? memberEmail.toLowerCase().trim() : null,
          paymentInfoConfigured: true,
        }
        await updateMembers([...ledger.members, newMember], ledger.name)
        showToast('Thêm thành viên thành công')
      }}
      onUpdateMember={async (memberId, newName, memberEmail, paymentDetails) => {
        const updatedMembers = ledger.members.map((member) =>
          member.id === memberId
            ? {
                ...member,
                name: newName,
                email: memberEmail ? memberEmail.toLowerCase().trim() : null,
                ...paymentDetails,
                bankName: paymentDetails.bankName?.trim().toLocaleUpperCase('vi-VN') || null,
                accountHolder: paymentDetails.accountHolder?.trim().toLocaleUpperCase('vi-VN') || null,
                accountNumber: paymentDetails.accountNumber?.trim() || null,
                paymentInfoConfigured: true,
              }
            : member
        )
        await updateMembers(updatedMembers, ledger.name)
        showToast('Đã lưu thông tin thành viên')
      }}
      onUpdateMemberAvatar={async (memberId, avatarUrl) => {
        const updatedMembers = ledger.members.map((member) => member.id === memberId ? { ...member, avatarUrl } : member)
        await updateMembers(updatedMembers, ledger.name)
      }}
      onUpdateOwnerAvatar={async (avatarUrl) => {
        await updateMembers(ledger.members, ledger.name, avatarUrl)
      }}
      onCreatePersonalLedger={async (name, memberNames) => {
        const created = normalizeLedger(await initializeCloudLedger(name, memberNames))
        setLedger(created)
        await writeLedger(created)
        await refreshMonthlyTotals()
        try {
          localStorage.removeItem('chia-tien-skipped-setup')
          localStorage.setItem('chia-tien-active-ledger-id', created.id)
          setActiveLedgerId(created.id)
          const list = await fetchUserLedgers()
          setUserLedgers(list)
        } catch {}
        showToast('Đã tạo sổ chi tiêu cá nhân thành công!')
      }}
      onLogout={() => {
        try {
          localStorage.removeItem('chia-tien-offline-email')
          localStorage.removeItem('chia-tien-skipped-setup')
          localStorage.removeItem('chia-tien-active-ledger-id')
          localStorage.removeItem('chia-tien-guest-ledger-id')
          localStorage.removeItem('chia-tien-guest-member-id')
          localStorage.removeItem('chia-tien-guest-member-name')
        } catch {}
        setShowAccount(false)
        void signOut()
        setSession(false)
        setUserEmail('')
        setLedger(null)
        setAuthMode('join_guest')
      }}
    />}
    {/* NOTE(VI): Lý do: Bấm '+ Thêm khoản chi' khi tài khoản chưa có nhóm thì mở thẳng form 'Bắt đầu sổ mới' theo yêu cầu người dùng
        Trước: Hiện toast thông báo và mở popup Tài khoản
        Sau: Mở trực tiếp form Bắt đầu sổ mới; điền tên nhóm và 4 thành viên xong là tạo sổ và sẵn sàng sử dụng
        Test: Bấm '+ Thêm khoản chi' khi chưa có nhóm -> Hiện ngay form Bắt đầu sổ mới */}
    {showCreateLedgerModal && (
      <CreatePersonalLedgerModal
        onClose={() => setShowCreateLedgerModal(false)}
        onCreate={async (name, memberNames) => {
          const created = normalizeLedger(await initializeCloudLedger(name, memberNames))
          setLedger(created)
          await writeLedger(created)
          await refreshMonthlyTotals()
          try {
            localStorage.removeItem('chia-tien-skipped-setup')
            localStorage.setItem('chia-tien-active-ledger-id', created.id)
            setActiveLedgerId(created.id)
            const list = await fetchUserLedgers()
            setUserLedgers(list)
          } catch {}
          setShowCreateLedgerModal(false)
          showToast('Đã tạo sổ chi tiêu cá nhân thành công!')
        }}
      />
    )}
    {showSettlementHistoryModal && (
      <SettlementHistoryModal
        members={allParticipants}
        settlements={periodSettlements}
        filteredSettlements={filteredSettlements}
        visibleSettlements={visibleSettlements}
        displaySettlements={displaySettlements}
        safeSettlementPage={safeSettlementPage}
        settlementPageCount={settlementPageCount}
        hasSettlementFilter={hasSettlementFilter}
        settlementFilters={settlementFilters}
        showSettlementFilters={showSettlementFilters}
        onToggleFilters={() => setShowSettlementFilters((open) => !open)}
        onFilterChange={(filters) => {
          setSettlementFilters(filters)
          setSettlementHistoryPage(1)
        }}
        onClearFilters={() => {
          setSettlementFilters({ fromDate: '', toDate: '', memberId: '' })
          setSettlementHistoryPage(1)
        }}
        onPageChange={setSettlementHistoryPage}
        onDeleteSettlement={(settlement) => setPendingSettlementDelete(settlement)}
        onClose={() => setShowSettlementHistoryModal(false)}
      />
    )}
  </div>
    {/* NOTE(VI): Lý do: Gộp menu Chốt sổ vào màn hình chính nên nút nổi chỉ dành cho chức năng Thêm khoản chi; nút Chốt sổ đã đưa vào vùng kỳ hiện tại
        Trước: Đổi nút nổi giữa Thêm khoản chi và Chốt sổ theo tab
        Sau: Luôn hiển thị nút Thêm khoản chi ở góc dưới phải
        Test: Kiểm tra góc dưới phải luôn hiển thị nút Thêm khoản chi */}
    <button
      type="button"
      className="button primary floating-add-expense"
      aria-label="Thêm khoản chi"
      title="Thêm khoản chi"
      onClick={() => {
        if (ledger.id === 'uncreated-personal-ledger' || ledger.members.length === 0) {
          setShowCreateLedgerModal(true)
          return
        }
        setEditing(null)
        setModal('expense')
      }}
    >
      <Plus size={18} />
      <span>Thêm khoản chi</span>
    </button>
    {toastMessage && (
      <div className="toast-notification" role="status" aria-live="polite">
        <span className="toast-icon"><Check size={14} strokeWidth={2.8} /></span>
        <span>{toastMessage}</span>
      </div>
    )}</>
}

function PaginationControls({ page, pageCount, total, onPageChange }: { page: number; pageCount: number; total: number; onPageChange: (page: number) => void }) {
  if (pageCount <= 1) return null
  const first = (page - 1) * 15 + 1
  const last = Math.min(page * 15, total)
  return <div className="pagination-controls"><span>{first} – {last} / {total}</span><div><button disabled={page <= 1} aria-label="Trang trước" onClick={() => onPageChange(page - 1)}><ChevronLeft size={16} /></button><span>{page} / {pageCount}</span><button disabled={page >= pageCount} aria-label="Trang sau" onClick={() => onPageChange(page + 1)}><ChevronRight size={16} /></button></div></div>
}

// NOTE(VI): Lý do: Tinh chỉnh lại UI Bill theo yêu cầu người dùng:
// 1. Đầu bill: Bỏ text "SỔ CHI TIÊU NHÓM" và "SỔ CHI TIÊU NHÓM MÌNH", bắt đầu ngay từ "PHIẾU THANH TOÁN"
// 2. Chi tiết từng khoản: Bỏ dòng "Chia đều" hoặc "Tùy chỉnh số tiền", nếu chia đều chỉ ghi tên thành viên, nếu chia theo % hoặc tiền thì ghi thẳng [Tên]: % hoặc số tiền
// 3. Nút bấm: Bỏ nút "Tải ảnh PNG", đưa nút "Sao chép ảnh bill" cùng hàng với "Copy text" và "Đóng", giữ nguyên màu xanh var(--green)
// 4. Mã QR: Cập nhật hình ảnh mã QR ngân hàng Techcombank gọn gàng, giữ nguyên toàn bộ thông tin tài khoản
// 5. Cuối bill: Bỏ phần cảm ơn và mã vạch gạch đứng, bill kết thúc gọn gàng ngay sau mã QR
// Test: Mở Bill -> Thấy bill gọn sạch chuẩn phiếu in nhiệt, các đường gạch đứt sắc nét, 3 nút bấm nằm thẳng 1 hàng; bấm "Sao chép ảnh bill" rồi dán vào Zalo/Messenger hiển thị ảnh hoàn chỉnh
function ReceiptPaymentDetails({ recipients }: { recipients: Member[] }) {
  if (!recipients.length) return null
  return <div className="receipt-payment-section">
    <div className="receipt-section-title">THÔNG TIN CHUYỂN KHOẢN</div>
    {recipients.map((member) => {
      const bankName = member.bankName?.trim().toLocaleUpperCase('vi-VN')
      const accountHolder = member.accountHolder?.trim().toLocaleUpperCase('vi-VN')
      const accountNumber = member.accountNumber?.trim()
      const qrDataUrl = member.paymentQrDataUrl
      const hasTextInfo = Boolean(bankName || accountHolder || accountNumber)
      return <div className="receipt-payee-card" key={member.id}>
        <div className="receipt-payee-name">Người nhận: <b>{member.name}</b></div>
        {hasTextInfo && <div className="receipt-bank-card">
          {bankName && <div>Ngân hàng: <b>{bankName}</b></div>}
          {accountHolder && <div>Chủ tài khoản: <b>{accountHolder}</b></div>}
          {accountNumber && <div>Số tài khoản: <b className="receipt-account-number">{accountNumber}</b></div>}
        </div>}
        {qrDataUrl && <div className="receipt-qr-wrap">
          <img src={qrDataUrl} alt={`Mã QR chuyển khoản của ${member.name}`} className="receipt-qr-code" />
          <div className="receipt-qr-hint">Quét mã QR của {member.name} để chuyển khoản</div>
        </div>}
      </div>
    })}
  </div>
}

function BillModal({
  groupName: _groupName,
  expenses,
  members,
  subtitle = 'Tổng hợp các khoản chi.',
  ledger,
  includePriorBalances = false,
  onClose,
  showToast,
}: {
  groupName: string
  expenses: Expense[]
  members: Member[]
  subtitle?: string
  ledger?: Ledger
  includePriorBalances?: boolean
  onClose: () => void
  showToast?: (msg: string) => void
}) {
  const [copiedText, setCopiedText] = useState(false)
  const [downloadingChunks, setDownloadingChunks] = useState(false)
  const [downloadProgress, setDownloadProgress] = useState('')
  const [downloadedChunks, setDownloadedChunks] = useState(false)
  const receiptRef = useRef<HTMLDivElement>(null)
  const chunkRefs = useRef<(HTMLDivElement | null)[]>([])

  const total = expenses.reduce((sum, expense) => sum + expense.amount, 0)
  const billTitle = includePriorBalances ? 'PHIẾU THANH TOÁN' : 'PHIẾU THANH TOÁN THEO BỘ LỌC'
  const totalHeading = includePriorBalances ? 'TỔNG CHI TIÊU KỲ NÀY' : 'TỔNG CHI TIÊU'
  const memberName = (id: string) => members.find((member) => member.id === id)?.name ?? 'Thành viên'
  const transferName = (id: string) => {
    const participant = members.find((member) => member.id === id)
    return participant ? participantDisplayName(participant, ledger) : 'Thành viên'
  }

  // NOTE(VI): Lý do: Cắt danh sách khoản chi thành từng nhóm tối đa 10 hóa đơn/ảnh theo yêu cầu người dùng
  // Trước: Toàn bộ khoản chi nằm trên 1 ảnh dài duy nhất, nếu nhiều hóa đơn (ví dụ 45) thì ảnh rất dài và zoom khó đọc
  // Sau: Tách mảng 10 phần tử: Phần 1 (đầu bill + 10 khoản đầu), các phần giữa (10 khoản tiếp theo), phần cuối (các khoản còn lại + tổng kết, phân chia & QR)
  // Test: Tạo 15 hoặc 45 khoản chi -> kiểm tra mảng chunks chia đúng 2 hoặc 5 phần, mỗi phần tối đa 10 khoản
  const CHUNK_SIZE = 10
  const expenseChunks = useMemo(() => {
    if (!expenses.length) return []
    const chunks: Expense[][] = []
    for (let i = 0; i < expenses.length; i += CHUNK_SIZE) {
      chunks.push(expenses.slice(i, i + CHUNK_SIZE))
    }
    return chunks
  }, [expenses])

  // NOTE(VI): Lý do: Tách Trang 1 thành riêng trang Thông tin thanh toán (Header + Số tiền cần chuyển + QR code),
  // các trang tiếp theo chứa danh sách khoản chi (mỗi trang 10 khoản, trang cuối có Tổng tiền + Phân chia).
  // Trước: Trang 1 nhét cả Thông tin thanh toán lẫn 10 khoản chi đầu tiên
  // Sau: Trang 1 chỉ gồm đầu bill đến hết "Quét mã VietQR trên app ngân hàng để chuyển khoản nhanh", Trang 2 trở đi là danh sách khoản chi
  // Test: Bấm "Tải ảnh cắt gọn" -> Trang 1 xuất ra ảnh Thông tin thanh toán & QR, Trang 2 xuất ra 10 khoản chi đầu
  const totalSheets = expenseChunks.length > 0 ? 1 + expenseChunks.length : 1

  const dateGroups = expenses.reduce<{ date: string; expenses: Expense[] }[]>((groups, expense) => {
    const current = groups[groups.length - 1]
    if (current?.date === expense.date) current.expenses.push(expense)
    else groups.push({ date: expense.date, expenses: [expense] })
    return groups
  }, [])

  // Bảng phân chia theo từng người trong các khoản chi của bill
  const memberBreakdown = useMemo(() => {
    const shareMap = new Map<string, number>()
    const paidMap = new Map<string, number>()
    for (const exp of expenses) {
      paidMap.set(exp.payerId, (paidMap.get(exp.payerId) || 0) + exp.amount)
      for (const split of exp.splits) {
        if (split.amount > 0) {
          shareMap.set(split.memberId, (shareMap.get(split.memberId) || 0) + split.amount)
        }
      }
    }
    return members
      .map((m) => ({
        id: m.id,
        name: m.name,
        share: shareMap.get(m.id) || 0,
        paid: paidMap.get(m.id) || 0,
      }))
      .filter((item) => item.share > 0 || item.paid > 0)
      .sort((a, b) => b.share - a.share)
  }, [expenses, members])

  // NOTE(VI): Lý do: Bổ sung gợi ý số tiền cần chuyển vào mục "SỐ TIỀN CẦN CHUYỂN" ngay trên bill theo yêu cầu người dùng
  // Trước: Bill chỉ có danh sách chi tiêu và bảng chia tiền từng người ở cuối, không có gợi ý rõ người nào cần chuyển cho ai
  // Sau: Tự động tính toán số tiền cần chuyển (Ai trả ai bao nhiêu) và đặt ngay trước mục Thông tin chuyển khoản ở đầu bill
  // Test: Mở bill -> Thấy rõ mục "SỐ TIỀN CẦN CHUYỂN" (ví dụ: Kha trả Thương: 183.000 đ) ngay trên khung mã QR
  const transferSuggestions = useMemo(() => {
    if (includePriorBalances && ledger) {
      return suggestSettlements(ledger).map((suggestion) => {
        const from = members.find((member) => member.id === suggestion.fromMemberId)
        const to = members.find((member) => member.id === suggestion.toMemberId)
        const breakdown = getMemberDebtBreakdown(ledger, suggestion.fromMemberId)
        return {
          fromName: from ? participantDisplayName(from, ledger) : 'Thành viên',
          toName: to ? participantDisplayName(to, ledger) : 'Thành viên',
          toMemberId: suggestion.toMemberId,
          amount: suggestion.amount,
          note: breakdown.note ?? undefined,
          pastDebt: breakdown.pastBalance < 0 ? -breakdown.pastBalance : undefined,
        }
      })
    }
    const creditors = memberBreakdown
      .map((m) => ({ memberId: m.id, name: transferName(m.id), amount: m.paid - m.share }))
      .filter((x) => x.amount > 0)
      .sort((a, b) => b.amount - a.amount)
    const debtors = memberBreakdown
      .map((m) => ({ memberId: m.id, name: transferName(m.id), amount: m.share - m.paid }))
      .filter((x) => x.amount > 0)
      .sort((a, b) => b.amount - a.amount)

    const list: { fromName: string; toName: string; toMemberId: string; amount: number; note?: string; pastDebt?: number }[] = []
    let d = 0
    let c = 0
    const dList = debtors.map((x) => ({ ...x }))
    const cList = creditors.map((x) => ({ ...x }))
    while (d < dList.length && c < cList.length) {
      const amount = Math.min(dList[d].amount, cList[c].amount)
      if (amount > 0) {
        const breakdown = includePriorBalances && ledger ? getMemberDebtBreakdown(ledger, dList[d].memberId) : { note: null, pastBalance: 0 }
        list.push({ fromName: dList[d].name, toName: cList[c].name, toMemberId: cList[c].memberId, amount, note: breakdown.note ?? undefined, pastDebt: breakdown.pastBalance < 0 ? -breakdown.pastBalance : undefined })
      }
      dList[d].amount -= amount
      cList[c].amount -= amount
      if (dList[d].amount <= 0) d++
      if (cList[c].amount <= 0) c++
    }
    return list
  }, [memberBreakdown, ledger, members, includePriorBalances])

  const paymentRecipients = useMemo(() => {
    const recipientIds = [...new Set(transferSuggestions.map((suggestion) => suggestion.toMemberId))]
    return recipientIds
      .map((id) => members.find((member) => member.id === id))
      .filter((member): member is Member => Boolean(member))
      .map(getMemberPaymentInfo)
      .filter((member) => Boolean(member.bankName?.trim() || member.accountHolder?.trim() || member.accountNumber?.trim() || member.paymentQrDataUrl))
  }, [transferSuggestions, members])

  const billText = useMemo(() => {
    return [
      `----------------------------------------`,
      `          ${billTitle}`,
      `----------------------------------------`,
      ...(subtitle ? [`Kỳ: ${subtitle}`] : []),
      `Ngày lập : ${formatDate(today())}`,
      `Tổng chi : ${money(total)} (${expenses.length} khoản)`,
      `----------------------------------------`,
      `SỐ TIỀN CẦN CHUYỂN:`,
      ...(transferSuggestions.length
        ? transferSuggestions.map((s) => `• ${s.fromName} chuyển ${s.toName}: ${money(s.amount)}${s.note ? ` (${s.note})` : ''}`)
        : [`• Đã cân bằng số dư (0 đ)`]),
      ...(paymentRecipients.length ? [
        `----------------------------------------`,
        `THÔNG TIN CHUYỂN KHOẢN:`,
        ...paymentRecipients.flatMap((member) => [
          `Người nhận: ${member.name}`,
          ...(member.bankName?.trim() ? [`Ngân hàng : ${member.bankName.trim().toLocaleUpperCase('vi-VN')}`] : []),
          ...(member.accountHolder?.trim() ? [`Chủ TK    : ${member.accountHolder.trim().toLocaleUpperCase('vi-VN')}`] : []),
          ...(member.accountNumber?.trim() ? [`Số TK     : ${member.accountNumber.trim()}`] : []),
          ...(member.paymentQrDataUrl ? [`Mã QR     : Có trong ảnh bill`] : []),
        ]),
      ] : []),
      `----------------------------------------`,
      `DANH SÁCH KHOẢN CHI:`,
      ...dateGroups.flatMap((group) => [
        `\n[ ${formatDate(group.date)} ]`,
        ...group.expenses.flatMap((expense, idx) => {
          const splits = expense.splits.filter((s) => s.amount > 0)
          let splitDesc = ''
          if (expense.splitMode === 'equal') {
            splitDesc = `   Chia cho  : ${splits.map((s) => memberName(s.memberId)).join(', ')}`
          } else if (expense.splitMode === 'percent') {
            splitDesc = `   Tỷ lệ chia: ` + splits.map((s) => `${memberName(s.memberId)}: ${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format((s.amount / (expense.amount || 1)) * 100)}% (${money(s.amount)})`).join(' · ')
          } else {
            splitDesc = `   Tiền chia : ` + splits.map((s) => `${memberName(s.memberId)}: ${money(s.amount)}`).join(' · ')
          }
          return [
            `${String(idx + 1).padStart(2, '0')}. ${expense.title} : ${money(expense.amount)}`,
            `   Người trả : ${memberName(expense.payerId)}`,
            splitDesc,
            ...(expense.note ? [`   Ghi chú   : ${expense.note}`] : []),
          ]
        }),
      ]),
      `----------------------------------------`,
      `Số lượng : ${expenses.length} khoản chi`,
      `TỔNG CỘNG: ${money(total)}`,
      `----------------------------------------`,
      `PHẦN PHẢI CHI TRẢ TỪNG NGƯỜI:`,
      ...memberBreakdown.map((m) => `• ${m.name}: ${money(m.share)}${m.paid > 0 ? ` (Đã chi trước: ${money(m.paid)})` : ''}`),
      `----------------------------------------`,
    ].join('\n')
  }, [subtitle, expenses, total, dateGroups, memberBreakdown, transferSuggestions, paymentRecipients])

  async function prepareReceiptRenderOptions(node: HTMLElement) {
    const imgs = Array.from(node.querySelectorAll('img'))
    await Promise.all(
      imgs.map(async (img) => {
        if (!img.complete) {
          await new Promise<void>((resolve) => {
            img.onload = () => resolve()
            img.onerror = () => resolve()
          })
        }
        if (img.decode) {
          try {
            await img.decode()
          } catch {
            // ignore decode error
          }
        }
      })
    )

    const width = Math.max(
      node.scrollWidth,
      node.offsetWidth,
      Math.ceil(node.getBoundingClientRect().width),
      360
    )
    const height = Math.max(
      node.scrollHeight,
      node.offsetHeight,
      Math.ceil(node.getBoundingClientRect().height)
    )

    return {
      pixelRatio: 2.5,
      backgroundColor: '#ffffff',
      cacheBust: false,
      width,
      height,
      canvasWidth: width,
      canvasHeight: height,
      style: {
        transform: 'none',
        maxHeight: 'none',
        height: `${height}px`,
        width: `${width}px`,
        overflow: 'visible',
        margin: '0',
        border: 'none',
        boxShadow: 'none',
        borderRadius: '0',
      },
    }
  }

  async function copyTextFallback() {
    try {
      await navigator.clipboard.writeText(billText)
      setCopiedText(true)
      showToast?.('Đã sao chép văn bản bill')
    } catch {
      const textArea = document.createElement('textarea')
      textArea.value = billText
      textArea.style.position = 'fixed'
      textArea.style.opacity = '0'
      document.body.appendChild(textArea)
      textArea.select()
      const success = document.execCommand('copy')
      textArea.remove()
      setCopiedText(success)
      showToast?.(success ? 'Đã sao chép văn bản bill' : 'Không thể sao chép văn bản')
    }
    window.setTimeout(() => setCopiedText(false), 2200)
  }

  // NOTE(VI): Lý do: Khắc phục triệt để lỗi WebKit (Safari trên iPhone/iOS) không vẽ ảnh thẻ <img> bên trong SVG <foreignObject> khi xuất canvas
  // Trên iOS Safari, WebKit sandbox chặn hoàn toàn các thẻ <img> hoặc raster data bên trong foreignObject khi vẽ lên Canvas, khiến ảnh bill tải về bị mất mã QR (chỉ còn khung nét đứt trắng).
  // Giải pháp: Dùng toCanvas để xuất canvas layout gốc, sau đó dùng 2D Context (ctx.drawImage) vẽ đè mã QR VietQR Techcombank trực tiếp lên tọa độ khung QR trên canvas.
  // Trước: Dùng toBlob() -> tải bill về trên iPhone bị mất mã QR
  // Sau: toCanvas() + ctx.drawImage() trực tiếp -> ảnh QR hiển thị 100% đầy đủ, rõ nét trên cả iPhone, Android và máy tính
  // Test: Bấm "Tải ảnh bill" -> Mở ảnh phần 1 -> Thấy mã QR Techcombank LE THI LY THUONG hiển thị rõ nét bên trong khung viền
  async function renderReceiptNodeToBlob(node: HTMLElement): Promise<Blob> {
    const options = await prepareReceiptRenderOptions(node)
    const canvas = await toCanvas(node, options)

    const qrElements = Array.from(node.querySelectorAll('.receipt-qr-code')) as HTMLImageElement[]
    for (const qrEl of qrElements) {
      try {
        const width = options.width || 375
        const height = options.height || 600

        // Đo tọa độ phần tử QR tương đối so với thẻ cha node
        let relTop = 0
        let relLeft = 0
        let curr: HTMLElement | null = qrEl
        while (curr && curr !== node) {
          relTop += curr.offsetTop
          relLeft += curr.offsetLeft
          curr = curr.offsetParent as HTMLElement | null
        }

        // Bổ trợ độ chính xác bằng getBoundingClientRect
        const qrRect = qrEl.getBoundingClientRect()
        const nodeRect = node.getBoundingClientRect()
        if (nodeRect.width > 0 && qrRect.width > 0) {
          const gRelLeft = qrRect.left - nodeRect.left
          const gRelTop = qrRect.top - nodeRect.top
          if (!isNaN(gRelLeft) && gRelLeft >= 0 && gRelLeft < width) {
            relLeft = gRelLeft
          }
          if (!isNaN(gRelTop) && gRelTop >= 0 && gRelTop < height) {
            relTop = gRelTop
          }
        }

        const qrWidth = qrEl.offsetWidth || qrRect.width || 165
        const qrHeight = qrEl.offsetHeight || qrRect.height || 165

        // Đọc padding và border để vẽ chính xác vào lòng trong của khung viền nét đứt
        const compStyle = window.getComputedStyle(qrEl)
        const padLeft = parseFloat(compStyle.paddingLeft) || 4
        const padTop = parseFloat(compStyle.paddingTop) || 4
        const padRight = parseFloat(compStyle.paddingRight) || 4
        const padBottom = parseFloat(compStyle.paddingBottom) || 4
        const borderLeft = parseFloat(compStyle.borderLeftWidth) || 1
        const borderTop = parseFloat(compStyle.borderTopWidth) || 1
        const borderRight = parseFloat(compStyle.borderRightWidth) || 1
        const borderBottom = parseFloat(compStyle.borderBottomWidth) || 1

        const insetLeft = borderLeft + padLeft
        const insetTop = borderTop + padTop
        const innerW = Math.max(20, qrWidth - insetLeft - borderRight - padRight)
        const innerH = Math.max(20, qrHeight - insetTop - borderBottom - padBottom)

        const fallbackX = Math.max(0, (width - qrWidth) / 2)
        const safeRelLeft = (!isNaN(relLeft) && relLeft >= 0 && relLeft < width) ? relLeft : fallbackX
        const safeRelTop = (!isNaN(relTop) && relTop >= 0 && relTop < height) ? relTop : 200

        const scaleX = canvas.width / width
        const scaleY = canvas.height / height

        const destX = (safeRelLeft + insetLeft) * scaleX
        const destY = (safeRelTop + insetTop) * scaleY
        const destW = innerW * scaleX
        const destH = innerH * scaleY

        const ctx = canvas.getContext('2d')
        if (ctx) {
          const qrImg = new Image()
          qrImg.src = qrEl.src
          if (qrImg.decode) {
            try {
              await qrImg.decode()
            } catch {
              // ignore decode error
            }
          }
          if (!qrImg.complete) {
            await new Promise<void>((resolve) => {
              qrImg.onload = () => resolve()
              qrImg.onerror = () => resolve()
            })
          }
          const radius = Math.max(0, 4 * scaleX)
          ctx.save()
          ctx.beginPath()
          if (typeof ctx.roundRect === 'function') {
            ctx.roundRect(destX, destY, destW, destH, radius)
          } else {
            ctx.rect(destX, destY, destW, destH)
          }
          ctx.clip()
          ctx.drawImage(qrImg, destX, destY, destW, destH)
          ctx.restore()
        }
      } catch (err) {
        console.warn('Lỗi vẽ QR code trực tiếp lên canvas:', err)
      }
    }

    return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob)
        } else {
          try {
            const dataUrl = canvas.toDataURL('image/png')
            const byteString = atob(dataUrl.split(',')[1])
            const ab = new ArrayBuffer(byteString.length)
            const ia = new Uint8Array(ab)
            for (let k = 0; k < byteString.length; k++) {
              ia[k] = byteString.charCodeAt(k)
            }
            resolve(new Blob([ia], { type: 'image/png' }))
          } catch (e) {
            reject(e)
          }
        }
      }, 'image/png')
    })
  }

  // NOTE(VI): Lý do: Khắc phục triệt để lỗi trên iPhone (iOS Safari) chỉ tải được 1 ảnh và văng ra màn hình đen AnyDesk/QuickLook
  // Tách Trang 1 thành riêng trang Thông tin thanh toán (Header + Số tiền cần chuyển + QR code),
  // các trang tiếp theo chứa danh sách khoản chi (mỗi trang 10 khoản, trang cuối có Tổng tiền + Phân chia).
  // Trước: Trang 1 nhét cả Thông tin thanh toán lẫn 10 khoản chi đầu tiên
  // Sau: Trang 1 chỉ gồm đầu bill đến hết "Quét mã VietQR trên app ngân hàng để chuyển khoản nhanh", Trang 2 trở đi là danh sách khoản chi
  // Test: Bấm "Tải ảnh bill" -> Trang 1 xuất ra ảnh Thông tin thanh toán & QR, Trang 2 xuất ra 10 khoản chi đầu
  async function downloadChunkedImages() {
    if (!expenses.length) return
    setDownloadingChunks(true)
    try {
      const totalSheets = expenseChunks.length > 0 ? 1 + expenseChunks.length : 1
      const generatedFiles: { name: string; blob: Blob; file: File; url: string }[] = []
      const dateStr = today().replace(/-/g, '')

      for (let i = 0; i < totalSheets; i++) {
        setDownloadProgress(`Đang tạo (${i + 1}/${totalSheets})...`)
        const node = chunkRefs.current[i]
        if (!node) continue

        const blob = await renderReceiptNodeToBlob(node)
        if (!blob) throw new Error(`Không tạo được ảnh phần ${i + 1}`)

        const filename = totalSheets > 1
          ? `bill-${dateStr}-phan-${i + 1}-cua-${totalSheets}.png`
          : `bill-${dateStr}.png`

        const file = new File([blob], filename, { type: 'image/png' })
        const url = URL.createObjectURL(blob)
        generatedFiles.push({ name: filename, blob, file, url })
      }

      if (totalSheets === 1) {
        const single = generatedFiles[0]
        if (single) {
          if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [single.file] })) {
            try {
              await navigator.share({
                files: [single.file],
                title: 'Phiếu thanh toán',
              })
              setDownloadedChunks(true)
              showToast?.('Đã mở bảng lưu / chia sẻ ảnh bill!')
              return
            } catch (e: unknown) {
              if (e instanceof Error && e.name === 'AbortError') return
            }
          }
          const a = document.createElement('a')
          a.href = single.url
          a.download = single.name
          document.body.appendChild(a)
          a.click()
          document.body.removeChild(a)
          setDownloadedChunks(true)
          showToast?.('Đã tải về ảnh bill!')
        }
        return
      }

      const filesToShare = generatedFiles.map((f) => f.file)

      // Trên thiết bị hỗ trợ navigator.share (iPhone, iPad, Android): Mở bảng chia sẻ hệ thống với trọn bộ ảnh
      if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && navigator.canShare({ files: filesToShare })) {
        try {
          await navigator.share({
            files: filesToShare,
            title: `Phiếu thanh toán (${totalSheets} ảnh)`,
            text: subtitle || 'Phiếu thanh toán chi tiêu',
          })
          setDownloadedChunks(true)
          showToast?.(`Đã mở bảng lưu / gửi cả ${totalSheets} ảnh bill!`)
          return
        } catch (err: unknown) {
          if (err instanceof Error && err.name === 'AbortError') {
            return
          }
        }
      }

      // Trình duyệt không hỗ trợ share nhiều file (PC hoặc trình duyệt khác): Tự động nén ZIP và tải về
      setDownloadProgress('Đang nén file ZIP...')
      const zip = new JSZip()
      for (const item of generatedFiles) {
        zip.file(item.name, item.blob)
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' })
      const zipFilename = `bill-${dateStr}-tron-bo-${totalSheets}-anh.zip`
      const zipUrl = URL.createObjectURL(zipBlob)
      const a = document.createElement('a')
      a.href = zipUrl
      a.download = zipFilename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      setTimeout(() => URL.revokeObjectURL(zipUrl), 15000)

      setDownloadedChunks(true)
      showToast?.(`Đã tải về file ZIP trọn bộ ${totalSheets} ảnh!`)
    } catch (err) {
      console.error('Lỗi khi xuất ảnh cắt gọn:', err)
      showToast?.('Không thể xuất ảnh cắt gọn, vui lòng thử lại.')
    } finally {
      setDownloadingChunks(false)
      setDownloadProgress('')
    }
  }

  // NOTE(VI): Lý do: Bỏ khung tiêu đề bên ngoài (modal-heading) của popup in bill theo yêu cầu người dùng vì nội dung PHIẾU THANH TOÁN, Hóa đơn chi tiêu, Kỳ hiện tại đã có đầy đủ ngay trên bill
  // Trước: Có modal-heading hiển thị thêm 1 lần "PHIẾU THANH TOÁN", "Hóa đơn chi tiêu", "Kỳ hiện tại..." và lồng bill trong khung xám gây thừa thãi
  // Sau: Ẩn modal-heading (hideHeader), bỏ khung lồng ngoài, hiển thị trực tiếp duy nhất cái bill ở trên và 3 nút hành động ở dưới
  // Test: Bấm "In bill" -> Popup hiển thị trực tiếp tờ bill sạch sẽ tinh tế, ngay dưới là 3 nút Tải ảnh bill, Copy text, Đóng
  return (
    <Modal centered wide className="bill-modal" hideHeader title="" subtitle="" onClose={onClose}>
      <div className="bill-preview-wrapper">
        <div ref={receiptRef} className="thermal-receipt-paper bill-printable">
          {/* Header phong cách bill siêu thị / in nhiệt - Đã bỏ SỔ CHI TIÊU NHÓM và Tên nhóm */}
          <div className="receipt-header">
            <div className="receipt-doc-name">{billTitle}</div>
            {subtitle && <div className="receipt-subtitle">{subtitle}</div>}
            <div className="receipt-meta">Ngày tính: {formatDate(today())}</div>
          </div>

          <div className="receipt-divider" />

          {/* NOTE(VI): Lý do: Bổ sung thông tin tổng số tiền đã chi tiêu kỳ này vào đầu bill theo yêu cầu người dùng
              Trước: Đầu bill chỉ có ngày tính rồi đến số tiền cần chuyển, không thấy tổng tiền chi cả kỳ
              Sau: Thêm khung Tổng chi tiêu kỳ này (số lượng khoản chi + tổng tiền) ngay sau ngày tính
              Test: Mở bill -> Thấy rõ TỔNG CHI TIÊU KỲ NÀY nổi bật ngay phía trên Số tiền cần chuyển */}
          <div className="receipt-summary-block">
            <div className="receipt-summary-line">
              <span>Số lượng khoản chi:</span>
              <b>{expenses.length} khoản</b>
            </div>
            <div className="receipt-total-line">
              <span>{totalHeading}:</span>
              <strong className="receipt-grand-total">{money(total)}</strong>
            </div>
          </div>

          <div className="receipt-divider light" />

          {/* NOTE(VI): Lý do: Thêm mục SỐ TIỀN CẦN CHUYỂN và đưa THÔNG TIN CHUYỂN KHOẢN lên đầu bill theo yêu cầu người dùng
              Trước: Thông tin chuyển khoản nằm ở cuối bill; không có mục gợi ý số tiền cần chuyển ở đầu bill
              Sau: Đưa Số tiền cần chuyển và Thông tin chuyển khoản (kèm QR) lên ngay sau Ngày tính và trước Danh sách khoản chi
              Test: Mở bill -> Thấy ngay Số tiền cần chuyển (ai trả ai bao nhiêu) và Khung QR chuyển khoản ở phía trên */}
          <div className="receipt-section-title">SỐ TIỀN CẦN CHUYỂN</div>
          {transferSuggestions.length > 0 ? (
            <div className="receipt-transfer-list">
              {transferSuggestions.map((s, idx) => (
                <div key={idx} className="receipt-transfer-row">
                  <span className="receipt-transfer-names">
                    • <b>{s.fromName}</b> chuyển <b>{s.toName}</b>:
                    {s.note && <small className="receipt-transfer-note">{s.pastDebt ? <>Kỳ cũ còn <b>{money(s.pastDebt)}</b></> : s.note}</small>}
                  </span>
                  <strong className="receipt-transfer-amount">{money(s.amount)}</strong>
                </div>
              ))}
            </div>
          ) : (
            <div className="receipt-transfer-empty">Đã cân bằng số dư (0 đ)</div>
          )}

          <div className="receipt-divider light" />

          <ReceiptPaymentDetails recipients={paymentRecipients} />

          <div className="receipt-divider" />

          {/* Danh mục chi tiết các khoản chi */}
          <div className="receipt-section-title">DANH SÁCH KHOẢN CHI</div>
          <div className="receipt-table-header">
            <span>TÊN KHOẢN CHI</span>
            <span>TIỀN (VNĐ)</span>
          </div>
          <div className="receipt-divider light" />

          {dateGroups.length ? (
            dateGroups.map((group) => (
              <div key={group.date} className="receipt-date-block">
                <div className="receipt-date-label">📅 {formatDate(group.date)}</div>
                {group.expenses.map((expense) => {
                  const globalIdx = expenses.indexOf(expense) + 1
                  const splits = expense.splits.filter((s) => s.amount > 0)
                  return (
                    <div key={expense.id} className="receipt-item-row">
                      <div className="receipt-item-main">
                        <span className="receipt-item-title">
                          <b>{String(globalIdx).padStart(2, '0')}.</b> {expense.title}
                        </span>
                        <strong className="receipt-item-amount">{money(expense.amount)}</strong>
                      </div>
                      <div className="receipt-item-sub">
                        <span>Người trả: <b>{memberName(expense.payerId)}</b></span>
                      </div>
                      {/* Thể hiện chi tiết: nếu chia đều chỉ ghi tên, nếu % hoặc tiền ghi thẳng tên: % hoặc tiền */}
                      <div className="receipt-item-split-box">
                        {expense.splitMode === 'equal' ? (
                          <div className="receipt-split-names">
                            {splits.map((s) => memberName(s.memberId)).join(', ')}
                          </div>
                        ) : expense.splitMode === 'percent' ? (
                          <div className="receipt-split-detail-list">
                            {splits.map((s) => {
                              const pct = expense.amount > 0 ? ((s.amount / expense.amount) * 100).toFixed(1).replace('.0', '') : '0'
                              return (
                                <span key={s.memberId} className="receipt-split-chip">
                                  {memberName(s.memberId)}: <b>{pct}%</b> ({money(s.amount)})
                                </span>
                              )
                            })}
                          </div>
                        ) : (
                          <div className="receipt-split-detail-list">
                            {splits.map((s) => (
                              <span key={s.memberId} className="receipt-split-chip">
                                {memberName(s.memberId)}: <b>{money(s.amount)}</b>
                              </span>
                            ))}
                          </div>
                        )}
                        {expense.note && (
                          <div className="receipt-item-note">Ghi chú: {expense.note}</div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            ))
          ) : (
            <div className="receipt-empty">Không có khoản chi nào trong kỳ này.</div>
          )}

          <div className="receipt-divider double" />

          {/* Tổng kết tiền */}
          <div className="receipt-summary-block">
            <div className="receipt-summary-line">
              <span>Số lượng khoản chi:</span>
              <b>{expenses.length} khoản</b>
            </div>
            <div className="receipt-total-line">
              <span>TỔNG TIỀN:</span>
              <strong className="receipt-grand-total">{money(total)}</strong>
            </div>
          </div>

          <div className="receipt-divider" />

          {/* Bảng phân chia theo từng người trong nhóm */}
          <div className="receipt-section-title">PHẦN PHẢI CHI TRẢ TỪNG NGƯỜI</div>
          <div className="receipt-breakdown-list">
            {memberBreakdown.map((m) => (
              <div key={m.id} className="receipt-breakdown-row">
                <span className="receipt-member-name">• {m.name}</span>
                <div className="receipt-member-amounts">
                  <strong>{money(m.share)}</strong>
                  {m.paid > 0 && <small>Đã chi: {money(m.paid)}</small>}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* NOTE(VI): Lý do: Bỏ nút "Sao chép ảnh bill", đổi nút "Tải ảnh cắt gọn" thành "Tải ảnh bill" màu xanh primary theo yêu cầu người dùng
          Trước: Có 2 nút tải/sao chép ảnh (Sao chép ảnh bill màu xanh, Tải ảnh cắt gọn màu trắng)
          Sau: Chỉ còn 1 nút "Tải ảnh bill" màu xanh var(--green) nổi bật làm nút hành động chính, cùng với Copy text và Đóng
          Test: Mở popup In bill -> Thấy chỉ còn 3 nút, nút Tải ảnh bill màu xanh ở đầu hàng; bấm tải hoạt động chuẩn */}
      <div className="modal-actions bill-actions-row">
        <button
          type="button"
          className="button primary bill-download-chunk-btn"
          disabled={downloadingChunks || !expenses.length}
          onClick={() => void downloadChunkedImages()}
          title="Tải ảnh bill về máy để gửi lên nhóm chat hoặc lưu trữ"
        >
          <Download size={14} />
          <span>
            {downloadingChunks
              ? (downloadProgress || 'Đang tải...')
              : downloadedChunks
              ? 'Đã tải xong!'
              : (
                <>
                  <span className="btn-label-desktop">Tải ảnh bill</span>
                  <span className="btn-label-mobile">Tải ảnh</span>
                </>
              )}
          </span>
        </button>

        <button
          type="button"
          className="button secondary bill-copy-text-btn"
          disabled={!expenses.length || downloadingChunks}
          onClick={() => void copyTextFallback()}
          title="Sao chép toàn bộ nội dung dạng văn bản"
        >
          <ReceiptText size={14} />
          <span>{copiedText ? 'Đã chép' : 'Copy text'}</span>
        </button>
        <button type="button" className="button secondary bill-close-btn" onClick={onClose}>
          Đóng
        </button>
      </div>

      {/* Vùng render ngầm các ảnh bill cắt gọn từng 10 hóa đơn để chụp xuất ảnh */}
      <div
        className="bill-chunk-export-container"
        aria-hidden="true"
        style={{
          position: 'fixed',
          left: '-9999px',
          top: 0,
          width: '375px',
          pointerEvents: 'none',
          zIndex: -999,
        }}
      >
        {/* TRANG 1: ĐẦU BILL ĐẾN HẾT QUÉT MÃ VIETQR */}
        <div
          ref={(el) => {
            chunkRefs.current[0] = el
          }}
          className="thermal-receipt-paper bill-printable bill-chunk-paper"
        >
          <div className="receipt-header">
            <div className="receipt-doc-name">{billTitle}</div>
            {subtitle && <div className="receipt-subtitle">{subtitle}</div>}
            <div className="receipt-meta">Ngày tính: {formatDate(today())}</div>
          </div>

          <div className="receipt-divider" />

          {/* NOTE(VI): Lý do: Bổ sung thông tin tổng số tiền đã chi tiêu kỳ này vào bill đầu theo yêu cầu người dùng
              Trước: Bill đầu chỉ có ngày tính rồi đến số tiền cần chuyển, không thấy tổng tiền chi cả kỳ
              Sau: Thêm khung Tổng chi tiêu kỳ này (số lượng khoản chi + tổng tiền) ngay sau ngày tính
              Test: Bấm Tải ảnh cắt gọn -> Mở ảnh phần 1 -> Thấy TỔNG CHI TIÊU KỲ NÀY hiển thị rõ ràng */}
          <div className="receipt-summary-block">
            <div className="receipt-summary-line">
              <span>Số lượng khoản chi:</span>
              <b>{expenses.length} khoản</b>
            </div>
            <div className="receipt-total-line">
              <span>{totalHeading}:</span>
              <strong className="receipt-grand-total">{money(total)}</strong>
            </div>
          </div>

          <div className="receipt-divider light" />

          {/* SỐ TIỀN CẦN CHUYỂN */}
          <div className="receipt-section-title">SỐ TIỀN CẦN CHUYỂN</div>
          {transferSuggestions.length > 0 ? (
            <div className="receipt-transfer-list">
              {transferSuggestions.map((s, idx) => (
                <div key={idx} className="receipt-transfer-row">
                  <span className="receipt-transfer-names">
                    • <b>{s.fromName}</b> chuyển <b>{s.toName}</b>:
                    {s.note && <small className="receipt-transfer-note">{s.pastDebt ? <>Kỳ cũ còn <b>{money(s.pastDebt)}</b></> : s.note}</small>}
                  </span>
                  <strong className="receipt-transfer-amount">{money(s.amount)}</strong>
                </div>
              ))}
            </div>
          ) : (
            <div className="receipt-transfer-empty">Đã cân bằng số dư (0 đ)</div>
          )}

          <div className="receipt-divider light" />

          {/* THÔNG TIN CHUYỂN KHOẢN */}
          <ReceiptPaymentDetails recipients={paymentRecipients} />

          {/* NOTE(VI): Lý do: Đổi footer cuối bill 1 thành "--- PHẦN 1/Y ---" đồng bộ đúng số thứ tự của chính bill
              Trước: Cuối bill 1 ghi "--- DANH SÁCH KHOẢN CHI XEM TIẾP PHẦN 2 --->"
              Sau: Cuối bill 1 ghi "--- PHẦN 1/Y ---"
              Test: Tải ảnh bill -> Bill 1 kết thúc bằng "--- PHẦN 1/Y ---" */}
          {totalSheets > 1 && (
            <>
              <div className="receipt-divider" />
              <div className="receipt-chunk-footer-notice">
                --- PHẦN 1/{totalSheets} ---
              </div>
            </>
          )}
        </div>

        {/* TRANG 2 TRỞ ĐI: CÁC KHOẢN CHI (MỖI TRANG 10 KHOẢN) */}
        {expenseChunks.map((chunkExpenses, cIdx) => {
          const sheetIdx = cIdx + 1
          const sheetNum = cIdx + 2
          const isLast = cIdx === expenseChunks.length - 1

          const chunkDateGroups = chunkExpenses.reduce<{ date: string; expenses: Expense[] }[]>((groups, expense) => {
            const current = groups[groups.length - 1]
            if (current?.date === expense.date) current.expenses.push(expense)
            else groups.push({ date: expense.date, expenses: [expense] })
            return groups
          }, [])

          return (
            <div
              key={`chunk-${cIdx}`}
              ref={(el) => {
                chunkRefs.current[sheetIdx] = el
              }}
              className="thermal-receipt-paper bill-printable bill-chunk-paper"
            >
              {/* NOTE(VI): Lý do: Bỏ phần ngoặc (số thứ tự đầu - số thứ tự cuối) ở đầu danh sách khoản chi các trang 2+ theo yêu cầu người dùng
                  Trước: Tiêu đề hiển thị "DANH SÁCH KHOẢN CHI (1 - 10) · PHẦN 2/5"
                  Sau: Tiêu đề chỉ để "DANH SÁCH KHOẢN CHI" gọn gàng chuẩn bill
                  Test: Bấm Tải ảnh cắt gọn -> Mở ảnh trang 2 trở đi -> Thấy đầu bảng chỉ ghi đúng "DANH SÁCH KHOẢN CHI" */}
              <div className="receipt-section-title" style={{ marginTop: 0 }}>
                DANH SÁCH KHOẢN CHI
              </div>
              <div className="receipt-table-header">
                <span>TÊN KHOẢN CHI</span>
                <span>TIỀN (VNĐ)</span>
              </div>
              <div className="receipt-divider light" />

              {chunkDateGroups.map((group) => (
                <div key={group.date} className="receipt-date-block">
                  <div className="receipt-date-label">📅 {formatDate(group.date)}</div>
                  {group.expenses.map((expense) => {
                    const globalIdx = expenses.indexOf(expense) + 1
                    const splits = expense.splits.filter((s) => s.amount > 0)
                    return (
                      <div key={expense.id} className="receipt-item-row">
                        <div className="receipt-item-main">
                          <span className="receipt-item-title">
                            <b>{String(globalIdx).padStart(2, '0')}.</b> {expense.title}
                          </span>
                          <strong className="receipt-item-amount">{money(expense.amount)}</strong>
                        </div>
                        <div className="receipt-item-sub">
                          <span>Người trả: <b>{memberName(expense.payerId)}</b></span>
                        </div>
                        <div className="receipt-item-split-box">
                          {expense.splitMode === 'equal' ? (
                            <div className="receipt-split-names">
                              {splits.map((s) => memberName(s.memberId)).join(', ')}
                            </div>
                          ) : expense.splitMode === 'percent' ? (
                            <div className="receipt-split-detail-list">
                              {splits.map((s) => {
                                const pct = expense.amount > 0 ? ((s.amount / expense.amount) * 100).toFixed(1).replace('.0', '') : '0'
                                return (
                                  <span key={s.memberId} className="receipt-split-chip">
                                    {memberName(s.memberId)}: <b>{pct}%</b> ({money(s.amount)})
                                  </span>
                                )
                              })}
                            </div>
                          ) : (
                            <div className="receipt-split-detail-list">
                              {splits.map((s) => (
                                <span key={s.memberId} className="receipt-split-chip">
                                  {memberName(s.memberId)}: <b>{money(s.amount)}</b>
                                </span>
                              ))}
                            </div>
                          )}
                          {expense.note && (
                            <div className="receipt-item-note">Ghi chú: {expense.note}</div>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ))}

              {/* Trang cuối: Tổng kết tiền + Phần chia từng người */}
              {isLast && (
                <>
                  <div className="receipt-divider double" />

                  {/* Tổng kết tiền */}
                  <div className="receipt-summary-block">
                    <div className="receipt-summary-line">
                      <span>Số lượng khoản chi:</span>
                      <b>{expenses.length} khoản</b>
                    </div>
                    <div className="receipt-total-line">
                      <span>TỔNG TIỀN:</span>
                      <strong className="receipt-grand-total">{money(total)}</strong>
                    </div>
                  </div>

                  <div className="receipt-divider" />

                  {/* Bảng phân chia theo từng người trong nhóm */}
                  <div className="receipt-section-title">PHẦN PHẢI CHI TRẢ TỪNG NGƯỜI</div>
                  <div className="receipt-breakdown-list">
                    {memberBreakdown.map((m) => (
                      <div key={m.id} className="receipt-breakdown-row">
                        <span className="receipt-member-name">• {m.name}</span>
                        <div className="receipt-member-amounts">
                          <strong>{money(m.share)}</strong>
                          {m.paid > 0 && <small>Đã chi: {money(m.paid)}</small>}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {/* NOTE(VI): Lý do: Đánh số thứ tự phần x/y đồng bộ cho tất cả các bill ở cuối bill
                  Trước: Bill sau ghi "còn tiếp (phần x/y)" là chỉ số trang tiếp theo
                  Sau: Tất cả các bill đều kết thúc bằng "--- PHẦN X/Y ---" chỉ đúng số thứ tự của chính bill đó
                  Test: Bấm Tải ảnh bill -> Bill 2 là "--- PHẦN 2/5 ---", Bill cuối là "--- PHẦN 5/5 ---" */}
              {totalSheets > 1 && (
                <>
                  <div className="receipt-divider" />
                  <div className="receipt-chunk-footer-notice">
                    --- PHẦN {sheetNum}/{totalSheets} ---
                  </div>
                </>
              )}
            </div>
          )
        })}
      </div>
    </Modal>
  )
}

function ExpenseList({
  expenses,
  members,
  periods,
  onEdit,
  onDelete,
  onView,
  emptyText,
}: {
  expenses: Expense[]
  members: Member[]
  periods: SettlementPeriod[]
  onEdit: (expense: Expense) => void
  onDelete: (expense: Expense) => void
  onView: (expense: Expense) => void
  emptyText: string
}) {
  const [page, setPage] = useState(1)
  const pageCount = Math.max(1, Math.ceil(expenses.length / 15))
  const currentPage = Math.min(page, pageCount)
  const visibleExpenses = expenses.slice((currentPage - 1) * 15, currentPage * 15)
  useEffect(() => setPage(1), [expenses.length])
  if (!expenses.length) return <div className="empty-state"><div className="empty-icon"><ReceiptText size={20} /></div><p>{emptyText}</p></div>
  return <>
    <div className="expense-list">
      {visibleExpenses.map((expense) => {
        const payer = members.find((member) => member.id === expense.payerId)
        const Icon = categoryIcon(expense.category)
        const period = periods.find((item) => item.id === expense.periodId)
        const locked = period?.status !== 'open'
        return <div className={`expense-row ${locked ? 'expense-row-settled' : ''}`} key={expense.id}>
          <span className="expense-icon"><Icon size={17} /></span>
          <div className="expense-detail">
            <strong>{expense.title}</strong>
            <div className="expense-meta"><span>{formatDate(expense.date)} <i /> {payer?.name ?? 'Thành viên đã ngừng hoạt động'} đã trả</span></div>
            {period && period.status !== 'open' && <small className="settlement-date">Chốt sổ: {formatDate(period.endDate ?? period.settledAt ?? period.startDate)}</small>}
          </div>
          <span className="expense-split-count">{expense.splits.length} người</span>
          <strong className="expense-amount">{money(expense.amount)}</strong>
          {/* NOTE(VI): Lý do: Đổi icon sửa thành cây bút (Pencil), sửa lỗi font chữ hover s?a/x?a thành Sửa/Xóa tiếng Việt chuẩn, và thêm icon Info cạnh icon khóa cho hóa đơn đã khóa
              Trước: Icon Settings2, title s?a/x?a bị lỗi font, hóa đơn đã khóa chỉ có icon khóa LockKeyhole
              Sau: Icon Pencil, title Sửa/Xóa chuẩn UTF-8, thêm nút Info cạnh icon khóa để click xem chi tiết
              Test: Di chuột vào nút Sửa/Xóa -> hiện tooltip "Sửa", "Xóa"; hóa đơn đã khóa hiện icon Info cạnh khóa -> bấm vào hiện modal xem chi tiết */}
          <div className="row-actions">{locked
            ? <>
                <button type="button" aria-label="Xem chi tiết khoản chi" title="Xem chi tiết" onClick={() => onView(expense)}><Info size={15} /></button>
                <span title="Khoản chi thuộc kỳ đã chốt"><LockKeyhole size={15} /></span>
              </>
            : <>
                <button type="button" aria-label="Sửa khoản chi" title="Sửa" onClick={() => onEdit(expense)}><Pencil size={14} /></button>
                <button type="button" aria-label="Xóa khoản chi" title="Xóa" onClick={() => onDelete(expense)}><X size={15} /></button>
              </>}
          </div>
          {/* NOTE(VI): Lý do: Con dấu ĐÃ CHỐT SỔ đặt trực tiếp trên expense-row để căn thẳng hàng dọc từ trên xuống dưới, không bị lệch méo qua lại do số tiền ngắn/dài khác nhau
              Trước: Đặt trong expense-detail bị phụ thuộc độ rộng cột tiền, có góc nghiêng -8deg gây cảm giác méo
              Sau: Đặt trên expense-row với right cố định, nằm ngang ngay ngắn, thẳng hàng tắp từ trên xuống dưới
              Test: Mở Lịch sử chi tiêu -> Toàn bộ con dấu ĐÃ CHỐT SỔ thẳng tắp 1 hàng dọc từ trên xuống dưới, không méo */}
          {period && period.status !== 'open' && (
            <span className="paid-stamp" aria-hidden="true">
              <strong style={{ color: '#c32026', fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "DM Sans", sans-serif', fontWeight: 500, letterSpacing: '0.4px' }}>ĐÃ CHỐT SỔ</strong>
            </span>
          )}
        </div>
      })}
    </div>
    <PaginationControls page={currentPage} pageCount={pageCount} total={expenses.length} onPageChange={setPage} />
  </>
}

function CurrentMoneyOverview({ members, balances, ledger }: { members: Member[]; balances: Map<string, number>; ledger: Ledger }) {
  {/* NOTE(VI): Lý do: Bỏ text "Tự cập nhật theo tất cả khoản chi và lần trả." và bỏ text "Cần trả/Sẽ nhận" ở panel Số dư hiện tại; ẩn thành viên 0đ
      Trước: Có thẻ <p> phụ đề và thẻ <small> ghi Cần trả / Sẽ nhận; thành viên 0đ vẫn hiển thị
      Sau: Bỏ thẻ <p> và <small>, chỉ giữ avatar, tên và số tiền (+/-); thành viên 0đ được ẩn đi
      Test: Vào tab Khoản chi -> Panel Số dư hiện tại gọn sạch, thành viên 0đ không hiển thị */}
  return <section className="settlement-layout current-money-overview">
    <div className="panel balance-panel">
      <div className="panel-heading"><div><h2>Số dư hiện tại</h2></div></div>
      <div className="balance-list">{members.length ? members.map((member, index) => { const amount = balances.get(member.id) ?? 0; return <div className="balance-row" key={member.id}><MemberAvatar member={member} index={index} /><span className="person-info"><strong>{participantDisplayName(member, ledger)}</strong></span><strong className={`balance-amount ${amount > 0 ? 'positive' : amount < 0 ? 'negative' : ''}`}>{amount > 0 ? '+' : ''}{money(amount)}</strong></div> }) : <div className="empty-state compact"><p>Tất cả thành viên đã cân bằng số dư (0 đ).</p></div>}</div>
    </div>

  </section>
}

// NOTE(VI): Lý do: Bổ sung bóc tách nợ cũ và nợ mới vào text sao chép và UI dòng gợi ý chuyển tiền theo yêu cầu người dùng
// Trước: Chỉ hiển thị số tiền gộp chung, không biết nợ cũ bao nhiêu nợ mới bao nhiêu
// Sau: Tự động phân tích và gắn ghi chú (Kỳ cũ còn X, kỳ này Y) hoặc (Kỳ này Y - Đã trừ X kỳ trước), hỗ trợ cả khi copy và hiển thị trên giao diện
// Test: Tạo kỳ có thành viên nợ dồn kỳ cũ -> thấy dòng chú thích dưới tên trên UI và trong text khi bấm Sao chép
function SettlementSuggestionsPanel({
  suggestions,
  members,
  ledger,
  onRecord,
  groupName: _groupName,
  inline = false,
}: {
  suggestions: ReturnType<typeof suggestSettlements>
  members: Member[]
  ledger: Ledger
  onRecord: (fromId: string, toId: string, amount: number, fromType: 'member' | 'guest', toType: 'member' | 'guest') => void
  groupName?: string
  inline?: boolean
}) {
  const [copied, setCopied] = useState(false)

  const suggestionText = useMemo(() => {
    if (!suggestions.length) return ''
    return suggestions
      .map((s) => {
        const fromMember = members.find((m) => m.id === s.fromMemberId)
        const toMember = members.find((m) => m.id === s.toMemberId)
        const from = fromMember ? participantDisplayName(fromMember, ledger) : 'Thành viên'
        const to = toMember ? participantDisplayName(toMember, ledger) : 'Thành viên'
        const breakdown = getMemberDebtBreakdown(ledger, s.fromMemberId)
        const noteStr = breakdown.note ? ` (${breakdown.note})` : ''
        return `${from} chuyển ${to}: ${money(s.amount)}${noteStr}`
      })
      .join('\n')
  }, [suggestions, members, ledger])

  async function copySuggestions() {
    if (!suggestionText) return
    try {
      await navigator.clipboard.writeText(suggestionText)
      setCopied(true)
    } catch {
      const textArea = document.createElement('textarea')
      textArea.value = suggestionText
      textArea.style.position = 'fixed'
      textArea.style.opacity = '0'
      document.body.appendChild(textArea)
      textArea.select()
      const success = document.execCommand('copy')
      textArea.remove()
      setCopied(success)
    }
    window.setTimeout(() => setCopied(false), 2200)
  }

  return <div className={`panel ${inline ? 'inline-suggestions-panel' : ''}`}>
    <div className="panel-heading">
      <h2>Gợi ý chuyển tiền</h2>
      {suggestions.length > 0 && (
        <button
          type="button"
          className={`filter-button ${copied ? 'active' : ''}`}
          onClick={() => void copySuggestions()}
          title="Sao chép nội dung chuyển tiền để gửi vào nhóm chat"
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
          <span>{copied ? 'Đã chép' : 'Sao chép'}</span>
        </button>
      )}
    </div>
    {suggestions.length ? <div className="suggestion-list">{suggestions.map((suggestion) => {
      const from = members.find((member) => member.id === suggestion.fromMemberId)
      const to = members.find((member) => member.id === suggestion.toMemberId)
      if (!from || !to) return null
      const breakdown = getMemberDebtBreakdown(ledger, from.id)
      return <div className="suggestion-row" key={`${from.id}-${to.id}`}>
        {/* NOTE(VI): Lý do: Đổi "chuyển cho" thành "trả" và đặt icon avatar người nhận ngay trước tên người nhận
            Trước: (Avatar from) Kha chuyển cho Thương (Avatar to ở cuối)
            Sau: (Avatar from) Kha trả (Avatar to) Thương
            Test: Vào tab Quyết toán -> Kiểm tra mục Gợi ý chuyển tiền: hiển thị icon người chuyển, tên, chữ "trả", icon người nhận, tên người nhận */}
        <div className="suggestion-people">
          <MemberAvatar member={from} index={members.indexOf(from)} />
          <span className="suggestion-name">{participantDisplayName(from, ledger)}</span>
          <span className="suggestion-verb">chuyển</span>
          <MemberAvatar member={to} index={members.indexOf(to)} />
          <span className="suggestion-name">{participantDisplayName(to, ledger)}</span>
        </div>
        <strong>{money(suggestion.amount)}</strong>
        {/* NOTE(VI): Lý do: Bỏ chữ "Đã trả", chỉ để dấu check ✓ theo yêu cầu người dùng
            Trước: Nút gồm icon Check + chữ "Đã trả", chiếm nhiều diện tích khiến tên thành viên bị co ngắn (Th..., Thư...)
            Sau: Nút chỉ còn dấu check ✓ gọn gàng, tăng không gian hiển thị tên thành viên
            Test: Xem bảng Gợi ý chuyển tiền -> Tên hiển thị đầy đủ hơn, nút xác nhận là icon check ✓ gọn đẹp */}
        <button
          type="button"
          className="button small-button suggestion-check-btn"
          onClick={() => onRecord(from.id, to.id, suggestion.amount, suggestion.fromType, suggestion.toType)}
          title="Xác nhận đã chuyển"
          aria-label={`Xác nhận ${from.name} đã chuyển cho ${to.name}`}
        >
          <Check size={15} strokeWidth={2.4} />
        </button>
        {breakdown.note && <div className="suggestion-debt-note">{breakdown.note}</div>}
      </div>
    })}</div> : <div className="empty-state compact"><div className="empty-icon"><Check size={20} /></div><strong>Sổ đang cân bằng</strong><p>Không còn khoản nào cần chốt sổ.</p></div>}
  </div>
}

// NOTE(VI): Lý do: Đặt số tiền vào ô nhập (input) ngay từ đầu để người dùng có thể xác nhận ngay hoặc click thẳng vào ô sửa số tiền nếu trả thiếu/khác mức gợi ý, không cần nút bấm trung gian "Sửa số tiền"
// Trước: Hiển thị text tĩnh kèm nút "Sửa số tiền" phải bấm mới hiện ô nhập
// Sau: Ô input hiển thị sẵn số tiền gợi ý, cho phép sửa trực tiếp hoặc bấm "Xác nhận đã trả" ngay lập tức
// Test: Bấm "Đã trả" ở gợi ý -> thấy ô số tiền hiển thị sẵn số tiền gợi ý; bấm thẳng "Xác nhận đã trả" -> lưu đúng số tiền; click vào ô sửa số khác -> lưu đúng số mới
function ConfirmSettlementModal({ from, to, amount, onClose, onConfirm }: { from: string; to: string; amount: number; onClose: () => void; onConfirm: (actualAmount: number) => Promise<void> }) {
  const [saving, setSaving] = useState(false)
  const [customAmount, setCustomAmount] = useState(String(amount))
  const parsedAmount = Number(customAmount.replace(/\D/g, '')) || 0

  async function confirm() {
    if (parsedAmount <= 0) return
    setSaving(true)
    try {
      await onConfirm(parsedAmount)
    } finally {
      setSaving(false)
    }
  }

  return <Modal centered eyebrow={null} title="Xác nhận đã trả" subtitle="Chỉ xác nhận nếu khoản tiền đã được chuyển." onClose={onClose}>
    <div className="confirm-settlement-content">
      <div className="confirm-transfer">
        <span className="confirm-member">{from.slice(0, 1)}</span>
        <ArrowRight size={17} />
        <span className="confirm-member receiver">{to.slice(0, 1)}</span>
      </div>
      <p><strong>{from}</strong> đã chuyển cho <strong>{to}</strong></p>
      <div style={{ margin: '6px 0 2px', display: 'grid', justifyItems: 'center', gap: '5px' }}>
        <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
          <input
            type="text"
            inputMode="numeric"
            style={{
              textAlign: 'center',
              fontSize: '22px',
              fontWeight: 800,
              fontFamily: 'Manrope, sans-serif',
              padding: '10px 28px 10px 14px',
              width: '190px',
              borderRadius: '12px',
              border: '1.5px solid #287b5d',
              outline: 'none',
              color: '#287b5d',
              background: '#ffffff',
            }}
            value={customAmount ? new Intl.NumberFormat('vi-VN').format(parsedAmount) : ''}
            onChange={(e) => setCustomAmount(e.target.value.replace(/\D/g, ''))}
          />
          <span style={{ position: 'absolute', right: '14px', fontWeight: 800, fontSize: '18px', color: '#287b5d', pointerEvents: 'none' }}>₫</span>
        </div>
        <small style={{ fontSize: '12px', color: '#666e66' }}>Nhập số tiền thực tế đã chuyển</small>
      </div>
    </div>
    <div className="modal-actions">
      <button type="button" className="button secondary" disabled={saving} onClick={onClose}>Chưa, quay lại</button>
      <button type="button" className="button primary" disabled={saving || parsedAmount <= 0} onClick={() => void confirm()}>
        <Check size={16} /> {saving ? 'Đang lưu...' : 'Xác nhận đã trả'}
      </button>
    </div>
  </Modal>
}

function ConfirmDeleteSettlementModal({ from, to, amount, onClose, onConfirm }: { from: string; to: string; amount: number; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [deleting, setDeleting] = useState(false)
  async function confirm() { setDeleting(true); try { await onConfirm() } finally { setDeleting(false) } }
  return <Modal centered eyebrow={null} title="Xóa giao dịch trả tiền?" subtitle="Số dư và gợi ý chuyển tiền sẽ được tính lại." onClose={onClose}>
    <div className="confirm-delete-content"><strong>{from} đã trả cho {to}</strong><b>{money(amount)}</b></div>
    <div className="modal-actions"><button type="button" className="button secondary" disabled={deleting} onClick={onClose}>Giữ lại</button><button type="button" className="button danger" disabled={deleting} onClick={() => void confirm()}>{deleting ? 'Đang xóa...' : 'Xóa giao dịch'}</button></div>
  </Modal>
}

// NOTE(VI): Lý do: Rút gọn thông báo popup chốt kỳ ngắn gọn, rõ ràng theo yêu cầu người dùng
// Trước: Chữ dài và bị dồn cục "Kỳ chi tiêu sẽ được đóng lại và mở kỳ mới từ ngày tiếp theo..."
// Sau: Đúng format: Xác nhận chốt kỳ? / Kỳ chi tiêu sẽ được đóng lại và mở kỳ mới / Kỳ chốt này từ ngày x đến ngày y / Tất cả hóa đơn... / ĐÃ THANH TOÁN (xuống dòng riêng)
// Test: Bấm Chốt kỳ -> Kiểm tra thông báo gọn gàng, rõ ràng, con dấu ĐÃ THANH TOÁN nổi bật ở dòng riêng
function ConfirmClosePeriodModal({
  startDate,
  endDate,
  onClose,
  onConfirm,
}: {
  startDate: string
  endDate: string
  onClose: () => void
  onConfirm: () => Promise<void>
}) {
  const [closing, setClosing] = useState(false)
  async function confirm() {
    setClosing(true)
    try {
      await onConfirm()
    } finally {
      setClosing(false)
    }
  }
  return (
    <Modal
      centered
      eyebrow={null}
      title="Xác nhận chốt sổ?"
      subtitle="Kỳ chi tiêu sẽ được đóng lại và mở kỳ mới."
      onClose={onClose}
    >
      <div className="confirm-delete-content" style={{ gap: '10px', padding: '6px 0 16px' }}>
        <p style={{ margin: 0, color: '#323b34', fontSize: '13px', fontWeight: 600 }}>
          {startDate === endDate ? (
            <>Kỳ chốt này ngày <b>{formatDate(startDate)}</b></>
          ) : (
            <>Kỳ chốt này từ <b>{formatDate(startDate)}</b> đến <b>{formatDate(endDate)}</b></>
          )}
        </p>
        <div style={{ margin: '2px 0 0', color: '#687269', fontSize: '12.5px', lineHeight: 1.4 }}>
          Tất cả hóa đơn trong kỳ này sẽ được chuyển thành
        </div>
        <div className="paid-stamp" style={{ transform: 'none', margin: '2px 0 0', padding: '3px 10px' }}>
          <strong style={{ fontSize: '13px', letterSpacing: '0.5px', color: '#c32026', fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "DM Sans", sans-serif', fontWeight: 500 }}>ĐÃ CHỐT SỔ</strong>
        </div>
      </div>
      <div className="modal-actions">
        <button type="button" className="button secondary" disabled={closing} onClick={onClose}>
          Quay lại
        </button>
        <button type="button" className="button primary" disabled={closing} onClick={() => void confirm()}>
          <LockKeyhole size={15} /> {closing ? 'Đang chốt...' : 'Xác nhận chốt sổ'}
        </button>
      </div>
    </Modal>
  )
}

// NOTE(VI): Lý do: Đưa Lịch sử trả tiền vào popup Modal riêng theo yêu cầu người dùng khi gộp menu Chốt sổ vào màn hình chính
// Trước: Lịch sử trả tiền nằm trực tiếp ở trang Quyết toán/Chốt sổ
// Sau: Mở dạng modal khi bấm nút "Xem lịch sử trả tiền" trong vùng kỳ hiện tại; giữ nguyên toàn bộ bộ lọc, phân trang và nút xóa giao dịch
// Test: Bấm nút "Xem lịch sử trả tiền" -> modal mở lên -> kiểm tra danh sách, lật trang, bộ lọc và xóa giao dịch hoạt động chuẩn
function SettlementHistoryModal({
  members,
  settlements,
  filteredSettlements,
  visibleSettlements,
  displaySettlements,
  safeSettlementPage,
  settlementPageCount,
  hasSettlementFilter,
  settlementFilters,
  showSettlementFilters,
  onToggleFilters,
  onFilterChange,
  onClearFilters,
  onPageChange,
  onDeleteSettlement,
  onClose,
}: {
  members: Member[]
  settlements: Settlement[]
  filteredSettlements: Settlement[]
  visibleSettlements: Settlement[]
  displaySettlements: Settlement[]
  safeSettlementPage: number
  settlementPageCount: number
  hasSettlementFilter: boolean
  settlementFilters: { fromDate: string; toDate: string; memberId: string }
  showSettlementFilters: boolean
  onToggleFilters: () => void
  onFilterChange: (filters: { fromDate: string; toDate: string; memberId: string }) => void
  onClearFilters: () => void
  onPageChange: (page: number) => void
  onDeleteSettlement: (settlement: Settlement) => void
  onClose: () => void
}) {
  return (
    <Modal
      centered
      wide
      eyebrow="SỔ CHI TIÊU NHÓM"
      title="Lịch sử trả tiền"
      subtitle="Các lần thành viên đã chuyển tiền cho nhau"
      onClose={onClose}
    >
      <div style={{ display: 'grid', gap: '10px', padding: '4px 0 16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px' }}>
          <button
            type="button"
            className={`filter-button ${showSettlementFilters ? 'active' : ''}`}
            aria-expanded={showSettlementFilters}
            onClick={onToggleFilters}
          >
            <Filter size={14} /> <span>Lọc</span>
            {hasSettlementFilter && (
              <span className="filter-badge">
                {Object.values(settlementFilters).filter(Boolean).length}
              </span>
            )}
          </button>
        </div>

        {showSettlementFilters && (
          <div className="expense-filters">
            <div className="expense-filter-fields">
              <label>
                Từ ngày
                <input
                  type="date"
                  value={settlementFilters.fromDate}
                  onChange={(event) => onFilterChange({ ...settlementFilters, fromDate: event.target.value })}
                />
              </label>
              <label>
                Đến ngày
                <input
                  type="date"
                  value={settlementFilters.toDate}
                  onChange={(event) => onFilterChange({ ...settlementFilters, toDate: event.target.value })}
                />
              </label>
              <label>
                Thành viên
                <select
                  value={settlementFilters.memberId}
                  onChange={(event) => onFilterChange({ ...settlementFilters, memberId: event.target.value })}
                >
                  <option value="">Tất cả thành viên</option>
                  {members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="filters-footer">
              <span />
              <button disabled={!hasSettlementFilter} onClick={onClearFilters}>
                Xóa bộ lọc
              </button>
            </div>
          </div>
        )}

        {filteredSettlements.length ? (
          <>
            <div className="settlement-history">
              {visibleSettlements.map((settlement) => {
                const from = members.find((member) => member.id === settlement.fromMemberId)
                const to = members.find((member) => member.id === settlement.toMemberId)
                return (
                  <div className="history-row" key={settlement.id}>
                    <button
                      type="button"
                      className="history-icon history-delete-button"
                      aria-label="Xóa khoản trả tiền"
                      title="Xóa khoản trả tiền"
                      onClick={() => onDeleteSettlement(settlement)}
                    >
                      <Check size={16} />
                    </button>
                    <div>
                      <strong>
                        {from?.name} đã trả cho {to?.name}
                      </strong>
                      <small>
                        {formatDate(settlement.date)}
                        {settlement.note && ` · ${settlement.note}`}
                      </small>
                    </div>
                    <strong>{money(settlement.amount)}</strong>
                  </div>
                )
              })}
            </div>
            <PaginationControls
              page={safeSettlementPage}
              pageCount={settlementPageCount}
              total={displaySettlements.length}
              onPageChange={onPageChange}
            />
            {!hasSettlementFilter && settlements.length > 30 && (
              <p style={{ textAlign: 'center', fontSize: '11.5px', color: '#666e66', margin: '8px 0 2px' }}>
                Hiển thị 2 trang gần nhất. Dùng bộ lọc để xem các khoản cũ hơn.
              </p>
            )}
          </>
        ) : (
          <div className="empty-state compact">
            <p>
              {settlements.length
                ? 'Không tìm thấy giao dịch phù hợp với bộ lọc.'
                : 'Chưa có lần trả tiền nào.'}
            </p>
          </div>
        )}
      </div>
      <div className="modal-actions">
        <button type="button" className="button secondary full" onClick={onClose}>
          Đóng
        </button>
      </div>
    </Modal>
  )
}

// NOTE(VI): Lý do: Modal form Bắt đầu sổ mới dùng chung khi người dùng bấm + Thêm khoản chi (lúc chưa có nhóm) hoặc bấm + Tạo sổ trong popup Tài khoản
// Trước: Code form bị lặp lại trong popup Tài khoản, khi click + Thêm khoản chi thì chỉ hiện toast và mở popup Tài khoản
// Sau: Tách thành component dùng chung CreatePersonalLedgerModal, mở trực tiếp từ cả 2 nơi (nút + Thêm khoản chi và popup Tài khoản)
// Test: Bấm + Thêm khoản chi khi chưa tạo nhóm -> Mở ngay form Bắt đầu sổ mới; Bấm + Tạo sổ trong popup Tài khoản -> cũng mở form này
function CreatePersonalLedgerModal({
  onClose,
  onCreate,
}: {
  onClose: () => void
  onCreate: (name: string, memberNames: string[]) => Promise<void>
}) {
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')

  return (
    <div
      className="avatar-lightbox-backdrop"
      style={{ zIndex: 10000 }}
      onClick={() => {
        if (!creating) onClose()
      }}
    >
      <div
        className="auth-card setup-card"
        style={{ margin: 0, width: 'min(100%, 420px)', maxHeight: '92vh', overflowY: 'auto', position: 'relative' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'grid', placeItems: 'center', margin: '0 auto 16px', color: 'var(--green, #257b5c)' }}>
          <Wallet size={46} strokeWidth={2} />
        </div>
        <span className="eyebrow" style={{ display: 'block', textAlign: 'center' }}>BẮT ĐẦU SỔ MỚI</span>
        <h1>Nhóm mình có những ai?</h1>
        <p>Đặt tên sổ và điền tên bốn thành viên. Bạn có thể đổi tên sau.</p>
        <form
          onSubmit={async (event) => {
            event.preventDefault()
            const form = new FormData(event.currentTarget)
            const sName = String(form.get('name') ?? 'Sổ chi tiêu').trim() || 'Sổ chi tiêu'
            const names = [1, 2, 3, 4].map((i) => String(form.get(`member${i}`) ?? '').trim())
            if (names.some((name) => !name)) {
              setError('Vui lòng điền đủ tên 4 thành viên.')
              return
            }
            setCreating(true)
            setError('')
            try {
              await onCreate(sName, names)
            } catch (err: any) {
              setError(err?.message || 'Không tạo được sổ chi tiêu.')
              setCreating(false)
            }
          }}
          className="auth-form"
        >
          <label>
            Tên sổ
            <input name="name" defaultValue="Sổ chi tiêu" required />
          </label>
          <div className="member-input-grid">
            {['Thành viên 1', 'Thành viên 2', 'Thành viên 3', 'Thành viên 4'].map((label, i) => (
              <label key={label}>
                {label}
                <input name={`member${i + 1}`} placeholder={['Linh', 'Minh', 'Anh', 'Huy'][i]} required />
              </label>
            ))}
          </div>
          {error && <div className="form-error">{error}</div>}
          <div style={{ display: 'flex', gap: '8px', marginTop: '14px' }}>
            <button
              type="button"
              className="button secondary"
              style={{ flex: 1, height: '40px', fontSize: '13px' }}
              disabled={creating}
              onClick={onClose}
            >
              Hủy
            </button>
            <button
              type="submit"
              className="button primary"
              style={{ flex: 2, height: '40px', fontSize: '13px' }}
              disabled={creating}
            >
              {creating ? 'Đang tạo...' : 'Tạo sổ chi tiêu'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

// NOTE(VI): Lý do: Popup form đăng ký / đăng nhập tài khoản khi người dùng chưa có tài khoản bấm "Đăng ký" hoặc bấm "Tạo sổ" trong popup Tài khoản
// Trước: Chưa có popup đăng ký từ trong modal Tài khoản, người dùng vào sổ bằng UUID không có cách nào đăng ký tài khoản mà không đăng xuất
// Sau: Hiển thị form đăng ký / đăng nhập có nút Hủy, đóng được dễ dàng; khi đăng ký/đăng nhập thành công thì tự động liên kết tài khoản
// Test: Khách vào bằng ID -> Mở Tài khoản -> Thấy 'Chưa có tài khoản' + nút Đăng ký -> Bấm Đăng ký -> Hiện form -> Bấm Hủy đóng lại được
function RegisterModal({
  onClose,
  onShowToast,
  onSuccess,
}: {
  onClose: () => void
  onShowToast?: (msg: string) => void
  onSuccess?: (email: string) => void
}) {
  const [mode, setMode] = useState<'signup' | 'login'>('signup')
  const [submitting, setSubmitting] = useState(false)
  const [authError, setAuthError] = useState('')
  const [notice, setNotice] = useState('')

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setAuthError('')
    setNotice('')
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email') ?? '').trim()
    const password = String(form.get('password') ?? '')
    if (!email || !password) return
    setSubmitting(true)
    try {
      if (mode === 'signup') {
        await signUp(email, password)
        setNotice('Đã gửi yêu cầu đăng ký! Nếu email cần xác nhận, vui lòng mở liên kết trong hộp thư trước khi đăng nhập.')
        if (onShowToast) onShowToast('Đã gửi yêu cầu đăng ký!')
      } else {
        await signIn(email, password)
        if (onShowToast) onShowToast('Đăng nhập thành công!')
        if (onSuccess) onSuccess(email)
        onClose()
      }
    } catch (err: any) {
      setAuthError(err?.message || (mode === 'signup' ? 'Không thể tạo tài khoản.' : 'Không thể đăng nhập.'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="avatar-lightbox-backdrop"
      style={{ zIndex: 10000 }}
      onClick={() => { if (!submitting) onClose() }}
    >
      <div
        className="auth-card"
        style={{ margin: 0, width: 'min(100%, 390px)', maxHeight: '92vh', overflowY: 'auto', position: 'relative' }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          style={{
            position: 'absolute',
            top: '12px',
            right: '12px',
            background: '#f3f4f6',
            border: 'none',
            borderRadius: '50%',
            width: '28px',
            height: '28px',
            display: 'grid',
            placeItems: 'center',
            cursor: 'pointer',
            color: '#4b5563',
          }}
          title="Đóng"
        >
          <X size={15} />
        </button>

        <div style={{ display: 'grid', placeItems: 'center', margin: '0 auto 12px', color: 'var(--green, #257b5c)' }}>
          <Wallet size={40} strokeWidth={2} />
        </div>

        {mode === 'signup' ? (
          <>
            <h1 style={{ fontSize: '20px', margin: '0 0 6px' }}>Tạo tài khoản quản lý</h1>
            <p style={{ margin: '0 0 16px', fontSize: '13px', color: '#687066' }}>
              Đăng ký để tạo và lưu trữ các sổ chi tiêu của riêng bạn.
            </p>
            <form onSubmit={(e) => void handleSubmit(e)} className="auth-form">
              <label>Email
                <input autoFocus name="email" type="email" required placeholder="ban@email.com" />
              </label>
              <label>Mật khẩu
                <input name="password" type="password" minLength={6} required placeholder="Ít nhất 6 ký tự" />
              </label>
              {authError && <div className="form-error">{authError}</div>}
              {notice && (
                <div style={{ background: '#f0fdf4', color: '#166534', padding: '10px 12px', borderRadius: '8px', fontSize: '12px', border: '1px solid #bbf7d0', marginBottom: '8px', lineHeight: 1.4 }}>
                  {notice}
                </div>
              )}
              <div style={{ display: 'flex', gap: '8px', marginTop: '14px' }}>
                <button
                  type="button"
                  className="button secondary"
                  style={{ flex: 1, height: '40px', fontSize: '13px' }}
                  disabled={submitting}
                  onClick={onClose}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="button primary"
                  style={{ flex: 1.5, height: '40px', fontSize: '13px' }}
                  disabled={submitting}
                >
                  {submitting ? 'Đang tạo...' : 'Tạo tài khoản'}
                </button>
              </div>
            </form>
            <button
              type="button"
              className="text-button"
              onClick={() => { setAuthError(''); setNotice(''); setMode('login') }}
              style={{ color: '#687066', marginTop: '12px' }}
            >
              Đã có tài khoản? Đăng nhập
            </button>
            <p className="hint" style={{ marginTop: '8px', fontSize: '11px' }}>
              Nếu email cần xác nhận, hãy mở liên kết trong hộp thư trước khi đăng nhập.
            </p>
          </>
        ) : (
          <>
            <h1 style={{ fontSize: '20px', margin: '0 0 6px' }}>Đăng nhập</h1>
            <p style={{ margin: '0 0 16px', fontSize: '13px', color: '#687066' }}>
              Đăng nhập để mở và lưu trữ các sổ chi tiêu của bạn.
            </p>
            <form onSubmit={(e) => void handleSubmit(e)} className="auth-form">
              <label>Email
                <input autoFocus name="email" type="email" required placeholder="ban@email.com" />
              </label>
              <label>Mật khẩu
                <input name="password" type="password" minLength={6} required placeholder="Ít nhất 6 ký tự" />
              </label>
              {authError && <div className="form-error">{authError}</div>}
              <div style={{ display: 'flex', gap: '8px', marginTop: '14px' }}>
                <button
                  type="button"
                  className="button secondary"
                  style={{ flex: 1, height: '40px', fontSize: '13px' }}
                  disabled={submitting}
                  onClick={onClose}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="button primary"
                  style={{ flex: 1.5, height: '40px', fontSize: '13px' }}
                  disabled={submitting}
                >
                  {submitting ? 'Đang đăng nhập...' : 'Đăng nhập'}
                </button>
              </div>
            </form>
            <button
              type="button"
              className="text-button"
              onClick={() => { setAuthError(''); setNotice(''); setMode('signup') }}
              style={{ color: '#687066', marginTop: '12px' }}
            >
              Chưa có tài khoản? Tạo mới
            </button>
          </>
        )}
      </div>
    </div>
  )
}

// NOTE(VI): Lý do: Popup chọn thành viên khi khách tham gia sổ bằng mã UUID theo yêu cầu người dùng
// Trước: Vào thẳng sổ với tên chung là "Khách (Không tài khoản)", không biết khách là ai trong nhóm
// Sau: Khi nhập UUID xong, hiện danh sách thành viên dạng pill avatar + tên để khách chọn mình là ai, bấm "Xác nhận vào nhóm" thì topbar hiển thị "[Tên thành viên] (Không tài khoản)"
// Test: Nhập mã UUID -> Hiện popup "Bạn là thành viên nào trong nhóm?" -> Bấm chọn "Kha" -> Bấm "Xác nhận vào nhóm" -> Vào sổ, topbar hiển thị "👤 Kha (Không tài khoản)"
function SelectGuestMemberModal({
  ledger,
  onSelect,
  onClose,
}: {
  ledger: Ledger
  onSelect: (member: Member) => void
  onClose: () => void
}) {
  const activeMembers = ledger.members.filter((m) => m.active)
  const [selectedId, setSelectedId] = useState<string>('')

  return (
    <div
      className="avatar-lightbox-backdrop"
      style={{ zIndex: 10000 }}
      onClick={onClose}
    >
      <div
        className="auth-card"
        style={{
          margin: 0,
          width: 'min(100%, 400px)',
          maxHeight: '92vh',
          overflowY: 'auto',
          position: 'relative',
          padding: '24px 20px',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          style={{
            position: 'absolute',
            top: '12px',
            right: '12px',
            background: '#f3f4f6',
            border: 'none',
            borderRadius: '50%',
            width: '28px',
            height: '28px',
            display: 'grid',
            placeItems: 'center',
            cursor: 'pointer',
            color: '#4b5563',
          }}
          title="Đóng"
        >
          <X size={15} />
        </button>

        <div style={{ display: 'grid', placeItems: 'center', margin: '0 auto 12px', color: 'var(--green, #257b5c)' }}>
          <UserRound size={40} strokeWidth={2} />
        </div>

        <span className="eyebrow" style={{ display: 'block', textAlign: 'center', marginBottom: '4px' }}>
          {ledger.name}
        </span>
        <h1 style={{ fontSize: '19px', margin: '0 0 6px', textAlign: 'center' }}>
          Bạn là thành viên nào trong nhóm?
        </h1>
        <p style={{ margin: '0 0 16px', fontSize: '13px', color: '#687066', textAlign: 'center', lineHeight: 1.45 }}>
          Chọn tên của bạn để hiển thị đúng các khoản chi và phần tiền cần chia.
        </p>

        <div className="account-group-members" style={{ justifyContent: 'center', margin: '14px 0 22px' }}>
          {activeMembers.map((member, index) => {
            const isSelected = member.id === selectedId
            return (
              <div
                key={member.id}
                role="button"
                tabIndex={0}
                className={`account-group-member ${isSelected ? 'active' : ''}`}
                onClick={() => setSelectedId(member.id)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setSelectedId(member.id) }}
                style={{
                  padding: '7px 14px 7px 7px',
                  fontSize: '13.5px',
                  transform: isSelected ? 'scale(1.05)' : 'none',
                  boxShadow: isSelected ? '0 2px 8px rgba(37, 123, 92, 0.25)' : 'none',
                  transition: 'all 0.15s ease',
                  userSelect: 'none',
                }}
              >
                <MemberAvatar member={member} index={index} className="tiny" />
                <span>{member.name}</span>
                {isSelected && <Check size={13} strokeWidth={2.5} style={{ marginLeft: '4px' }} />}
              </div>
            )
          })}
        </div>

        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            type="button"
            className="button secondary"
            style={{ flex: 1, height: '40px', fontSize: '13px' }}
            onClick={onClose}
          >
            Hủy
          </button>
          <button
            type="button"
            className="button primary"
            disabled={!selectedId}
            style={{ flex: 1.8, height: '40px', fontSize: '13px' }}
            onClick={() => {
              const found = activeMembers.find((m) => m.id === selectedId)
              if (found) onSelect(found)
            }}
          >
            <Check size={15} style={{ marginRight: '4px' }} /> Xác nhận vào nhóm
          </button>
        </div>
      </div>
    </div>
  )
}

function AccountModal({
  email,
  cloudEnabled,
  groupName,
  ownerAvatarUrl,
  members,
  currentMemberId,
  isOwner,
  userLedgers,
  activeLedgerId,
  shareCode,
  onRegenerateShareCode,
  onRefreshLedgers,
  focusRename,
  onShowToast,
  onClose,
  onUpdateGroupName,
  onAddMember,
  onUpdateMember,
  onUpdateMemberAvatar,
  onUpdateOwnerAvatar,
  onSwitchLedger,
  onCreatePersonalLedger,
  onLogout,
}: {
  email: string
  cloudEnabled: boolean
  groupName: string
  ownerAvatarUrl?: string | null
  members: Member[]
  currentMemberId?: string | null
  isOwner: boolean
  userLedgers: LedgerListItem[]
  activeLedgerId: string | null
  shareCode?: string | null
  onRegenerateShareCode?: (targetGroupId?: string) => Promise<string | void>
  onRefreshLedgers?: (email?: string) => Promise<void>
  focusRename?: boolean
  onShowToast?: (msg: string) => void
  onClose: () => void
  onUpdateGroupName?: (newName: string) => Promise<void>
  onAddMember: (name: string, email?: string | null) => Promise<void>
  onUpdateMember: (memberId: string, newName: string, email: string | null, paymentDetails: Pick<Member, 'bankName' | 'accountHolder' | 'accountNumber' | 'paymentQrDataUrl'>) => Promise<void>
  onUpdateMemberAvatar: (memberId: string, avatarUrl: string | null) => Promise<void>
  onUpdateOwnerAvatar: (avatarUrl: string | null) => Promise<void>
  onSwitchLedger: (ledgerId: string) => Promise<void>
  onCreatePersonalLedger?: (name: string, memberNames: string[]) => Promise<void>
  onLogout: () => void
}) {
  const activeMembers = members.filter((member) => member.active)
  const displayLedgers: LedgerListItem[] = userLedgers.length > 0
    ? userLedgers
    : (activeLedgerId && activeLedgerId !== 'uncreated-personal-ledger'
        ? [{ id: activeLedgerId || 'current', name: groupName, isOwner: isOwner }]
        : [])
  const hasOwnedLedger = displayLedgers.some((l) => l.isOwner) || isOwner

  const guestMember = (!email && members.length > 0)
    ? members.find((m) => m.id === currentMemberId)
      || (typeof window !== 'undefined'
          ? members.find((m) => m.id === (localStorage.getItem(`chia-tien-guest-member-id-${activeLedgerId}`) || localStorage.getItem('chia-tien-guest-member-id')))
            || members.find((m) => m.name === (localStorage.getItem(`chia-tien-guest-member-name-${activeLedgerId}`) || localStorage.getItem('chia-tien-guest-member-name')))
          : undefined)
    : undefined

  const guestIdx = guestMember ? members.indexOf(guestMember) : -1
  const displayAvatarUrl = guestMember ? guestMember.avatarUrl : ownerAvatarUrl
  const displayAvatarName = guestMember ? guestMember.name : (email || 'Tài khoản quản lý')
  const displayAvatarInitial = guestMember
    ? (guestMember.name.trim().charAt(0) || '?').toUpperCase()
    : (email?.charAt(0) || 'U').toUpperCase()
  const displayAvatarColor = guestMember
    ? memberColor(guestIdx >= 0 ? guestIdx : 0)
    : '#257b5c'
  const [showCreatePersonalForm, setShowCreatePersonalForm] = useState(false)
  const [showRegisterModal, setShowRegisterModal] = useState(false)
  const [sharingLedger, setSharingLedger] = useState<{ id: string; name: string; shareCode: string; isOwner: boolean } | null>(null)

  useEffect(() => {
    if (email) setShowRegisterModal(false)
  }, [email])
  const [editingLedgerId, setEditingLedgerId] = useState<string | null>(focusRename ? (activeLedgerId || 'current') : null)
  const [tempGroupName, setTempGroupName] = useState(groupName)
  const [savingGroupName, setSavingGroupName] = useState(false)

  useEffect(() => {
    if (focusRename) {
      setEditingLedgerId(activeLedgerId || 'current')
      setTempGroupName(groupName)
    }
  }, [focusRename, activeLedgerId, groupName])

  const [addingMember, setAddingMember] = useState(false)
  const [newMemberName, setNewMemberName] = useState('')
  const [newMemberEmail, setNewMemberEmail] = useState('')
  const [editingMember, setEditingMember] = useState<Member | null>(null)
  const [editMemberName, setEditMemberName] = useState('')
  const [editMemberEmail, setEditMemberEmail] = useState('')
  const [editBankName, setEditBankName] = useState('')
  const [editAccountHolder, setEditAccountHolder] = useState('')
  const [editAccountNumber, setEditAccountNumber] = useState('')
  const [editPaymentQrDataUrl, setEditPaymentQrDataUrl] = useState('')
  const [savingMember, setSavingMember] = useState(false)
  const [memberError, setMemberError] = useState('')
  const [previewAvatar, setPreviewAvatar] = useState<{ url?: string | null; name: string; color?: string; initial?: string } | null>(null)
  const [checkingVersion, setCheckingVersion] = useState(false)
  const [updatingVersion, setUpdatingVersion] = useState(false)
  const [versionStatus, setVersionStatus] = useState<'idle' | 'checking' | 'latest' | 'has_update' | 'error'>('idle')
  const [latestVersion, setLatestVersion] = useState<string | null>(null)
  const ownerFileInputRef = useRef<HTMLInputElement>(null)
  const memberFileInputRef = useRef<HTMLInputElement>(null)
  const paymentQrFileInputRef = useRef<HTMLInputElement>(null)
  const targetMemberIdRef = useRef<string | null>(null)

  const currentShareCode = shareCode || activeLedgerId || ''
  const [copiedCode, setCopiedCode] = useState(false)
  const [isRegenerating, setIsRegenerating] = useState(false)

  const handleCopyUuid = async (codeToCopy?: string) => {
    const code = codeToCopy || (sharingLedger?.shareCode) || currentShareCode
    if (!code) return
    try {
      await navigator.clipboard.writeText(code)
      setCopiedCode(true)
      setTimeout(() => setCopiedCode(false), 2000)
      if (onShowToast) onShowToast('Đã sao chép mã UUID!')
    } catch {
      if (onShowToast) onShowToast('Không thể sao chép tự động')
    }
  }

  const handleRegenerate = async (targetId?: string) => {
    if (isRegenerating || !onRegenerateShareCode) return
    const confirmed = window.confirm(
      'Bạn có chắc chắn muốn tạo mã UUID mới?\n\n' +
      'Lưu ý: Sau khi đổi, bất kỳ ai dùng mã cũ (nếu chưa lưu hoặc bị xóa cache) sẽ không thể vào sổ và phải dùng mã mới.'
    )
    if (!confirmed) return
    setIsRegenerating(true)
    try {
      const newCode = await onRegenerateShareCode(targetId)
      if (newCode && typeof newCode === 'string') {
        setSharingLedger((prev) => prev ? { ...prev, shareCode: newCode } : null)
      }
    } catch (err: any) {
      if (onShowToast) onShowToast(err?.message || 'Không thể tạo mã mới.')
    } finally {
      setIsRegenerating(false)
    }
  }

  // NOTE(VI): Lý do: Lấy phiên bản runtime từ window.__APP_VERSION__ (do version.js nạp vào) để ở localhost và prod luôn nhận đúng bản mới nhất mà không phụ thuộc vào việc restart process Vite
  // Trước: Dùng __APP_VERSION__ cứng của Vite define -> khi đổi version.js ở localhost mà chưa restart Vite dev thì số phiên bản bị lệch
  // Sau: Ưu tiên đọc window.__APP_VERSION__ runtime, fallback về __APP_VERSION__ compile-time
  // Test: Sửa version.js -> reload -> bản hiện tại cập nhật ngay lập tức
  const currentAppVersion = (typeof window !== 'undefined' && (window as any).__APP_VERSION__) || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0')

  async function handleCheckVersion() {
    setCheckingVersion(true)
    setVersionStatus('checking')
    try {
      const res = await fetch(`/version.js?_t=${Date.now()}`, { cache: 'no-store' })
      if (!res.ok) throw new Error('Không thể kết nối đến server kiểm tra phiên bản.')
      const text = await res.text()
      const match = text.match(/APP_VERSION\s*=\s*['"]([^'"]+)['"]/)
      const latest = match?.[1]
      if (latest) {
        setLatestVersion(latest)
        if (latest !== currentAppVersion) {
          setVersionStatus('has_update')
        } else {
          setVersionStatus('latest')
        }
      } else {
        setVersionStatus('latest')
      }
    } catch {
      setVersionStatus('error')
    } finally {
      setCheckingVersion(false)
    }
  }

  // NOTE(VI): Lý do: Xóa sạch CacheStorage và unregister Service Worker cũ trước khi reload để ép browser tải mã nguồn mới nhất, tránh tình trạng iOS/Safari bị kẹt trong cache cũ
  // Trước: Chỉ gọi reg.update() rồi window.location.reload() -> Safari vẫn phục vụ bundle cũ từ CacheStorage
  // Sau: Xóa toàn bộ caches, unregister Service Worker, reload với query param _reload
  // Test: Bấm "Cập nhật ngay" -> App hiện trạng thái Đang cập nhật, xóa cache và tải lại ngay bản mới
  async function handleApplyUpdate() {
    setUpdatingVersion(true)
    try {
      if ('caches' in window) {
        const cacheKeys = await caches.keys()
        await Promise.all(cacheKeys.map((key) => caches.delete(key)))
      }
      if ('serviceWorker' in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations()
        await Promise.all(registrations.map((reg) => reg.unregister()))
      }
    } catch (e) {
      console.warn('Lỗi khi xóa cache cập nhật:', e)
    }
    const cleanUrl = window.location.origin + window.location.pathname
    window.location.replace(`${cleanUrl}?_reload=${Date.now()}`)
  }

  async function handleOwnerAvatarFile(file: File) {
    setMemberError('')
    try {
      const dataUrl = await compressImageFile(file, 128)
      await onUpdateOwnerAvatar(dataUrl)
    } catch {
      setMemberError('Không thể xử lý ảnh đại diện tài khoản.')
    }
  }

  async function handleMemberAvatarFile(memberId: string, file: File) {
    setMemberError('')
    try {
      const dataUrl = await compressImageFile(file, 128)
      await onUpdateMemberAvatar(memberId, dataUrl)
    } catch {
      setMemberError('Không thể xử lý ảnh đại diện thành viên.')
    }
  }

  async function submitNewMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = newMemberName.trim()
    const email = newMemberEmail.trim() || null
    if (!name) return
    setSavingMember(true); setMemberError('')
    try {
      await onAddMember(name, email)
      setNewMemberName('')
      setNewMemberEmail('')
      setAddingMember(false)
    }
    catch (error) { setMemberError(error instanceof Error ? error.message : 'Không thể thêm thành viên.') }
    finally { setSavingMember(false) }
  }

  async function submitEditMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = editMemberName.trim()
    const email = editMemberEmail.trim() || null
    if (!name || !editingMember) return
    setSavingMember(true); setMemberError('')
    try {
      await onUpdateMember(editingMember.id, name, email, {
        bankName: editBankName.trim() || null,
        accountHolder: editAccountHolder.trim() || null,
        accountNumber: editAccountNumber.trim() || null,
        paymentQrDataUrl: editPaymentQrDataUrl || null,
      })
      setEditingMember(null)
      setEditMemberName('')
      setEditMemberEmail('')
      setEditBankName('')
      setEditAccountHolder('')
      setEditAccountNumber('')
      setEditPaymentQrDataUrl('')
    }
    catch (error) { setMemberError(error instanceof Error ? error.message : 'Không thể lưu thành viên.') }
    finally { setSavingMember(false) }
  }

  return <Modal centered eyebrow={null} title="Tài khoản" subtitle={cloudEnabled ? 'Tài khoản quản lý' : 'Lưu trên thiết bị này'} onClose={onClose}>
    <input
      ref={ownerFileInputRef}
      type="file"
      accept="image/*"
      style={{ display: 'none' }}
      onChange={(e) => {
        const file = e.target.files?.[0]
        if (file) void handleOwnerAvatarFile(file)
        e.target.value = ''
      }}
    />
    <input
      ref={memberFileInputRef}
      type="file"
      accept="image/*"
      style={{ display: 'none' }}
      onChange={(e) => {
        const file = e.target.files?.[0]
        const id = targetMemberIdRef.current
        if (file && id) void handleMemberAvatarFile(id, file)
        e.target.value = ''
      }}
    />
    <input
      ref={paymentQrFileInputRef}
      type="file"
      accept="image/*"
      style={{ display: 'none' }}
      onChange={(e) => {
        const file = e.target.files?.[0]
        if (file) {
          setMemberError('')
          void preparePaymentQrImage(file).then(setEditPaymentQrDataUrl).catch(() => setMemberError('Không thể xử lý ảnh mã QR.'))
        }
        e.target.value = ''
      }}
    />
    <div className="account-modal-info">
      {/* NOTE(VI): Lý do: Bấm vào avatar tài khoản để đổi ảnh đại diện
          Trước: Chỉ là icon cố định
          Sau: Nút bấm có biểu tượng camera overlay, bấm vào mở chọn ảnh và lưu
          Test: Bấm vào avatar tài khoản -> chọn ảnh -> ảnh đại diện cập nhật cả ở modal và topbar */}
      {/* NOTE(VI): Lý do: Bấm vào avatar để phóng to xem ảnh, bấm icon máy ảnh nhỏ để đổi avatar
          Trước: Bấm vào avatar mở ngay file picker đổi ảnh
          Sau: Bấm avatar phóng to ảnh preview, bấm icon camera để chọn file đổi ảnh
          Test: Bấm vào avatar xem ảnh to; bấm nút camera đổi avatar */}
      <div className="account-avatar-wrapper">
        <button
          type="button"
          className="account-avatar-btn"
          onClick={() => setPreviewAvatar({
            url: displayAvatarUrl,
            name: displayAvatarName,
            initial: displayAvatarInitial,
            color: displayAvatarColor,
          })}
          title="Bấm để xem ảnh phóng to"
        >
          <AccountAvatar
            avatarUrl={displayAvatarUrl}
            fallbackText={displayAvatarInitial}
            fallbackBg={displayAvatarColor}
            className="large"
            size={20}
          />
        </button>
        {isOwner && (
          <button
            type="button"
            className="account-avatar-cam-btn"
            onClick={() => ownerFileInputRef.current?.click()}
            title="Đổi avatar tài khoản"
          >
            <Camera size={11} />
          </button>
        )}
      </div>
      {/* NOTE(VI): Lý do: Đổi email đăng nhập cho khách chưa có tài khoản thành "Chưa có tài khoản" kèm nút Đăng ký theo yêu cầu người dùng
          Trước: Hiển thị "Khách (Không cần tài khoản)", không có nút đăng ký
          Sau: Hiển thị "Chưa có tài khoản" và nút "Đăng ký", bấm vào mở popup form đăng ký/đăng nhập có nút Hủy
          Test: Khách vào bằng ID -> Mở popup Tài khoản -> Thấy dòng "Chưa có tài khoản" và nút "Đăng ký" -> Bấm "Đăng ký" mở popup */}
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', minWidth: 0 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 }}>
          <span>Email đăng nhập</span>
          <strong style={{ color: email ? 'inherit' : '#b45309', whiteSpace: 'nowrap' }}>{email || 'Chưa có tài khoản'}</strong>
        </div>
        {!email && (
          <button
            type="button"
            className="button primary"
            style={{ height: '32px', fontSize: '12.5px', padding: '0 12px', whiteSpace: 'nowrap', flexShrink: 0, borderRadius: '8px' }}
            onClick={() => setShowRegisterModal(true)}
          >
            <UserPlus size={14} style={{ marginRight: '4px' }} /> Đăng ký
          </button>
        )}
      </div>
    </div>
    {/* NOTE(VI): Lý do: Ẩn phần Thông tin nhóm nếu chưa tạo sổ cá nhân hoặc đang xem sổ được mời theo yêu cầu người dùng
        Trước: Luôn hiển thị Thông tin nhóm (kể cả nhóm của sổ được mời)
        Sau: Chỉ hiển thị Thông tin nhóm khi tài khoản đã tạo sổ cá nhân và đang mở sổ cá nhân (hasOwnedLedger && isOwner)
        Test: Tài khoản được mời chưa tạo sổ -> Mở Tài khoản -> Ẩn hoàn toàn khối Thông tin nhóm */}
    {hasOwnedLedger && isOwner && (
      <section className="account-group-info">
        <div className="account-group-heading"><span>Thông tin nhóm</span></div>
        <div className="account-group-members">
          {activeMembers.map((member, index) => {
            const isEditing = editingMember?.id === member.id
            return (
              <div
                key={member.id}
                className={`account-group-member ${isEditing ? 'active' : ''}`}
              >
                <span
                  className={`member-avatar-click-zone ${isEditing ? 'is-editing' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (isEditing) {
                      targetMemberIdRef.current = member.id
                      memberFileInputRef.current?.click()
                    } else {
                      setPreviewAvatar({
                        url: member.avatarUrl,
                        name: member.name,
                        color: memberColor(index),
                        initial: (member.name.trim().charAt(0) || '?').toUpperCase(),
                      })
                    }
                  }}
                  title={isEditing ? 'Bấm vào avatar để đổi ảnh đại diện' : 'Bấm để xem ảnh phóng to'}
                >
                  <MemberAvatar member={member} index={index} className="tiny" />
                  {isEditing && (
                    <span className="avatar-cam-badge">
                      <Camera size={9} />
                    </span>
                  )}
                </span>
                <span
                  className={isOwner ? "member-name-clickable" : ""}
                  onClick={() => {
                    if (!isOwner) return
                    setAddingMember(false)
                    setMemberError('')
                    setEditingMember(member)
                    setEditMemberName(member.name)
                    setEditMemberEmail(member.email || '')
                    const paymentInfo = getMemberPaymentInfo(member)
                    setEditBankName(paymentInfo.bankName || '')
                    setEditAccountHolder(paymentInfo.accountHolder || '')
                    setEditAccountNumber(paymentInfo.accountNumber || '')
                    setEditPaymentQrDataUrl(paymentInfo.paymentQrDataUrl || '')
                  }}
                  title={isOwner ? "Bấm để đổi tên & gắn email đăng nhập" : undefined}
                >
                  {member.name}
                </span>
              </div>
            )
          })}
        </div>
        {!isOwner && (
          <div style={{ fontSize: '12px', color: '#4b5563', background: '#f3f4f6', padding: '8px 10px', borderRadius: '6px', marginTop: '8px' }}>
            ℹ️ Người dùng đang xem sổ với vai trò <b>Thành viên được mời</b>. Chỉ chủ sổ mới có quyền thêm/sửa thành viên và gắn email tài khoản.
          </div>
        )}
        {isOwner && !addingMember && !editingMember && (
          <button type="button" className="button secondary account-manage-members" onClick={() => { setAddingMember(true); setMemberError(''); setNewMemberName(''); setNewMemberEmail('') }}>
            <UserRoundPlus size={15} /> Thêm thành viên
          </button>
        )}
        {isOwner && addingMember && (
          <form className="account-add-member-form" onSubmit={(event) => void submitNewMember(event)}>
            <label>Tên thành viên mới
              <input autoFocus value={newMemberName} onChange={(event) => setNewMemberName(event.target.value)} maxLength={60} placeholder="Nhập tên thành viên" required />
            </label>
            <label style={{ marginTop: '8px' }}>
              <span>Email đăng nhập (để người dùng này cùng vào sổ)</span>
              <input type="email" value={newMemberEmail} onChange={(event) => setNewMemberEmail(event.target.value)} placeholder="ví dụ: email@gmail.com (không bắt buộc)" />
            </label>
            {memberError && <div className="form-error">{memberError}</div>}
            <div style={{ marginTop: '8px' }}>
              <button type="button" className="button secondary" disabled={savingMember} onClick={() => { setAddingMember(false); setNewMemberName(''); setNewMemberEmail(''); setMemberError('') }}>Hủy</button>
              <button type="submit" className="button primary" disabled={savingMember || !newMemberName.trim()}>{savingMember ? 'Đang thêm...' : 'Thêm'}</button>
            </div>
          </form>
        )}
        {isOwner && editingMember && (
          <form className="account-add-member-form" onSubmit={(event) => void submitEditMember(event)}>
            <label><span>Tên thành viên</span>
              <input autoFocus value={editMemberName} onChange={(event) => setEditMemberName(event.target.value)} maxLength={60} placeholder="Nhập tên thành viên" required />
            </label>
            <label style={{ marginTop: '8px' }}>
              <span>Liên kết email để người dùng này vào sửa sổ</span>
              <input type="email" value={editMemberEmail} onChange={(event) => setEditMemberEmail(event.target.value)} placeholder="ví dụ: email@gmail.com (không bắt buộc)" />
            </label>
            <div className="member-payment-editor">
              <div className="member-payment-editor-title">Thông tin chuyển khoản (không bắt buộc)</div>
              <label>Ngân hàng
                <input value={editBankName} onChange={(event) => setEditBankName(event.target.value.toLocaleUpperCase('vi-VN'))} maxLength={80} placeholder="Ví dụ: TECHCOMBANK" />
              </label>
              <label>Chủ tài khoản
                <input value={editAccountHolder} onChange={(event) => setEditAccountHolder(event.target.value.toLocaleUpperCase('vi-VN'))} maxLength={100} placeholder="Tên chủ tài khoản" />
              </label>
              <label>Số tài khoản
                <input value={editAccountNumber} onChange={(event) => setEditAccountNumber(event.target.value)} maxLength={60} placeholder="Số tài khoản" />
              </label>
              <div className="member-qr-editor">
                <span>Ảnh mã QR (không bắt buộc)</span>
                {editPaymentQrDataUrl && <img src={editPaymentQrDataUrl} alt={`Mã QR của ${editingMember.name}`} />}
                <div>
                  <button type="button" className="button secondary" disabled={savingMember} onClick={() => paymentQrFileInputRef.current?.click()}>
                    {editPaymentQrDataUrl ? 'Đổi ảnh QR' : 'Chọn ảnh QR'}
                  </button>
                  {editPaymentQrDataUrl && <button type="button" className="button secondary" disabled={savingMember} onClick={() => setEditPaymentQrDataUrl('')}>Xóa ảnh</button>}
                </div>
              </div>
            </div>
            {memberError && <div className="form-error">{memberError}</div>}
            <div style={{ marginTop: '8px' }}>
              <button type="button" className="button secondary" disabled={savingMember} onClick={() => { setEditingMember(null); setEditMemberName(''); setEditMemberEmail(''); setEditBankName(''); setEditAccountHolder(''); setEditAccountNumber(''); setEditPaymentQrDataUrl(''); setMemberError('') }}>Hủy</button>
              <button type="submit" className="button primary" disabled={savingMember || !editMemberName.trim()}>{savingMember ? 'Đang lưu...' : 'Lưu'}</button>
            </div>
          </form>
        )}
      </section>
    )}

    {/* NOTE(VI): Lý do: Bổ sung danh sách các sổ chi tiêu của người dùng (sổ do mình tạo và sổ được mời)
        Trước: Chỉ hiển thị sổ mặc định
        Sau: Hiển thị đầy đủ các sổ, có nhãn Chủ sổ / Được mời, bấm vào đổi sổ ngay lập tức và lưu vào localStorage
        Test: Có 2 sổ -> thấy danh sách 2 sổ -> bấm đổi sổ -> chuyển sang sổ kia và tải lại dữ liệu */}
    {/* NOTE(VI): Lý do: Bỏ text "✓ Đang mở", sổ đang mở được tô đậm hơn; chuyển icon Pencil sửa tên sang cuối dòng; thêm icon Share2 mở popup chia sẻ sổ
        Trước: Khung chia sẻ đặt cố định chiếm diện tích; có text "✓ Đang mở" ở cuối dòng; icon Pencil nằm cạnh nhãn Chủ sổ
        Sau: Bỏ khung chia sẻ tĩnh; sổ đang mở có viền xanh 2px và tên in đậm; icon Pencil và icon Share2 nằm ở cuối dòng; bấm Share2 mở popup chia sẻ
        Test: Mở modal Tài khoản -> Thấy sổ đang mở in đậm rõ rệt, không còn text "✓ Đang mở" -> Cuối dòng có icon Pencil và Share2 -> Bấm Share2 mở popup UUID */}
    {(() => {
      const displayLedgers: LedgerListItem[] = userLedgers.length > 0
        ? userLedgers
        : (activeLedgerId && activeLedgerId !== 'uncreated-personal-ledger'
            ? [{ id: activeLedgerId || 'current', name: groupName, isOwner: isOwner }]
            : [])
      return (
        <section className="account-group-info" style={{ marginTop: '12px', borderTop: '1px solid #e5e7eb', paddingTop: '12px' }}>
          <div className="account-group-heading"><span>Danh sách sổ chi tiêu ({displayLedgers.length > 0 ? displayLedgers.length : 1})</span></div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '8px' }}>
            {displayLedgers.map((l) => {
              const isActive = (l.id === activeLedgerId) || (displayLedgers.length === 1)
              const isEditingThis = editingLedgerId === l.id || (editingLedgerId === 'current' && isActive)
              return (
                <div
                  key={l.id}
                  onClick={() => { if (!isActive && !isEditingThis) void onSwitchLedger(l.id) }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    background: isActive ? '#f0fdf4' : '#ffffff',
                    border: isActive ? '2px solid #22c55e' : '1px solid #e5e7eb',
                    boxShadow: isActive ? '0 1px 3px rgba(34, 197, 94, 0.12)' : 'none',
                    cursor: (isActive || isEditingThis) ? 'default' : 'pointer',
                    gap: '8px',
                  }}
                >
                  {isEditingThis ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault()
                        const trimmed = tempGroupName.trim()
                        if (!trimmed || !onUpdateGroupName) return
                        setSavingGroupName(true)
                        setMemberError('')
                        try {
                          await onUpdateGroupName(trimmed)
                          setEditingLedgerId(null)
                        } catch (err: any) {
                          setMemberError(err?.message || 'Không thể đổi tên sổ.')
                        } finally {
                          setSavingGroupName(false)
                        }
                      }}
                      onClick={(e) => e.stopPropagation()}
                      style={{ display: 'flex', gap: '8px', alignItems: 'center', width: '100%' }}
                    >
                      <input
                        type="text"
                        value={tempGroupName}
                        onChange={(e) => setTempGroupName(e.target.value)}
                        style={{ flex: 1, padding: '5px 8px', borderRadius: '6px', border: '1px solid #d1d5db', fontSize: '13px', outline: 'none' }}
                        placeholder="Nhập tên mới..."
                        required
                        autoFocus
                      />
                      <button
                        type="submit"
                        className="button primary"
                        style={{ padding: '4px 10px', fontSize: '12px', height: '28px', whiteSpace: 'nowrap' }}
                        disabled={savingGroupName || !tempGroupName.trim()}
                      >
                        {savingGroupName ? 'Đang lưu...' : 'Lưu'}
                      </button>
                      <button
                        type="button"
                        className="text-button"
                        style={{ fontSize: '12px', padding: '4px 6px', whiteSpace: 'nowrap' }}
                        onClick={() => setEditingLedgerId(null)}
                      >
                        Hủy
                      </button>
                    </form>
                  ) : (
                    <>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <strong style={{
                            fontSize: isActive ? '13.5px' : '13px',
                            fontWeight: isActive ? 800 : 500,
                            color: isActive ? '#15803d' : '#111827',
                          }}>
                            {l.name}
                          </strong>
                          <span style={{
                            fontSize: '10px',
                            fontWeight: 600,
                            padding: '2px 6px',
                            borderRadius: '4px',
                            background: l.isOwner ? '#fef3c7' : '#e0e7ff',
                            color: l.isOwner ? '#92400e' : '#3730a3',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '3px',
                            flexShrink: 0,
                          }}>
                            {l.isOwner ? (
                              <>
                                <Crown size={11} strokeWidth={2.2} />
                                <span>Chủ sổ</span>
                              </>
                            ) : (
                              '👥 Được mời'
                            )}
                          </span>
                        </div>
                        {!l.isOwner && (
                          <div style={{ fontSize: '11px', color: '#4b5563', marginTop: '3px', lineHeight: 1.4 }}>
                            <span style={{ fontWeight: 600, color: '#374151' }}>Thành viên: </span>
                            {isActive && members && members.length > 0 ? (
                              members.filter((m) => m.active).map((m, idx, arr) => {
                                const isMe = m.name === l.linkedMemberName || m.id === l.linkedMemberId
                                return (
                                  <span key={m.id}>
                                    {isMe ? <strong style={{ color: '#166534' }}>{m.name} (là bạn)</strong> : m.name}
                                    {idx < arr.length - 1 ? ', ' : ''}
                                  </span>
                                )
                              })
                            ) : (
                              l.linkedMemberName ? <strong style={{ color: '#166534' }}>{l.linkedMemberName} (là bạn)</strong> : '—'
                            )}
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                        {!isActive && (
                          <button
                            type="button"
                            className="button secondary"
                            style={{ height: '28px', fontSize: '12px', padding: '0 8px', whiteSpace: 'nowrap' }}
                            onClick={(e) => { e.stopPropagation(); void onSwitchLedger(l.id) }}
                            title="Mở sổ này"
                          >
                            Mở
                          </button>
                        )}
                        {l.isOwner && (
                          <button
                            type="button"
                            style={{
                              background: '#ffffff',
                              border: '1px solid #d1d5db',
                              borderRadius: '6px',
                              width: '28px',
                              height: '28px',
                              padding: 0,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                              color: '#4b5563',
                            }}
                            title="Đổi tên sổ"
                            aria-label="Đổi tên sổ"
                            onClick={(e) => {
                              e.stopPropagation()
                              setEditingLedgerId(l.id)
                              setTempGroupName(l.name)
                            }}
                          >
                            <Pencil size={13} />
                          </button>
                        )}
                        {l.isOwner && (
                          <button
                            type="button"
                            style={{
                              background: '#ffffff',
                              border: '1px solid #d1d5db',
                              borderRadius: '6px',
                              width: '28px',
                              height: '28px',
                              padding: 0,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                              color: '#15803d',
                            }}
                            title="Chia sẻ sổ cho bạn bè (Không cần tài khoản)"
                            aria-label="Chia sẻ sổ cho bạn bè"
                            onClick={(e) => {
                              e.stopPropagation()
                              const code = (isActive ? currentShareCode : (l.shareCode || l.id))
                              setSharingLedger({
                                id: l.id,
                                name: l.name,
                                shareCode: code,
                                isOwner: l.isOwner,
                              })
                            }}
                          >
                            <Share2 size={13} />
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )
            })}

            {/* NOTE(VI): Lý do: Bổ sung dòng Sổ chi tiêu (chưa tạo) nếu tài khoản chưa có sổ cá nhân theo yêu cầu người dùng
                Trước: Người dùng được mời không có chỗ để tạo sổ cá nhân riêng của mình
                Sau: Hiển thị 1 sổ 'Sổ chi tiêu (chưa tạo)' kèm nút '+ Tạo sổ', click vào mở form Bắt đầu sổ mới
                Test: Đăng nhập tài khoản mới được mời -> Thấy dòng 'Sổ chi tiêu (chưa tạo)' -> Bấm vào hiện form tạo sổ -> Có nút Hủy và Tạo */}
            {/* NOTE(VI): Lý do: Khi khách chưa có tài khoản bấm Tạo sổ thì chuyển sang mở form Đăng ký thay vì form Bắt đầu sổ mới
                Trước: Luôn mở form CreatePersonalLedgerModal kể cả khi chưa có tài khoản
                Sau: Nếu chưa có tài khoản (!email) -> mở popup Đăng ký (RegisterModal); nếu đã có tài khoản -> mở form Tạo sổ
                Test: Khách vào bằng ID -> Bấm vào dòng Sổ chi tiêu (chưa tạo) hoặc nút "+ Tạo sổ" -> Mở form Đăng ký có nút Hủy */}
            {!hasOwnedLedger && onCreatePersonalLedger && (
              <div
                onClick={() => {
                  if (!email) {
                    setShowRegisterModal(true)
                  } else {
                    setShowCreatePersonalForm(true)
                  }
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '9px 12px',
                  borderRadius: '8px',
                  background: '#fafaf9',
                  border: '1.5px dashed #cbd5e1',
                  cursor: 'pointer',
                  transition: 'background 0.15s, border-color 0.15s',
                }}
                title={!email ? 'Bấm để đăng ký tài khoản và tạo sổ' : 'Bấm để tạo sổ chi tiêu cá nhân của bạn'}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <strong style={{ fontSize: '13px', color: '#4b5563' }}>Sổ chi tiêu</strong>
                    <span style={{
                      fontSize: '10px',
                      fontWeight: 600,
                      padding: '1px 6px',
                      borderRadius: '4px',
                      background: '#f1f5f9',
                      color: '#64748b',
                    }}>
                      chưa tạo
                    </span>
                  </div>
                  <span style={{ fontSize: '11px', color: '#9ca3af' }}>
                    {!email ? 'Cần đăng ký tài khoản để tạo sổ riêng' : 'Bấm vào đây để tạo sổ của riêng bạn'}
                  </span>
                </div>
                <button
                  type="button"
                  className="button secondary"
                  style={{ height: '28px', fontSize: '12px', padding: '0 10px', whiteSpace: 'nowrap' }}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (!email) {
                      setShowRegisterModal(true)
                    } else {
                      setShowCreatePersonalForm(true)
                    }
                  }}
                >
                  <Plus size={13} /> Tạo sổ
                </button>
              </div>
            )}
          </div>
        </section>
      )
    })()}
    {/* NOTE(VI): Lý do: Bổ sung mục "Thông tin phiên bản" có nút kiểm tra bản mới và cập nhật
        Trước: Chỉ có 1 dòng text nhỏ hiển thị số phiên bản
        Sau: Section đầy đủ hiển thị số bản hiện tại, nút "Kiểm tra bản mới", thông báo trạng thái và nút "Cập nhật ngay" nếu có bản mới
        Test: Mở modal Tài khoản -> Bấm "Kiểm tra bản mới" -> Hiện thông báo kiểm tra hoặc nút Cập nhật ngay */}
    <section className="account-version-info">
      <div className="account-version-header">
        <div>
          <span className="account-version-title">Thông tin phiên bản</span>
          <div className="account-version-number">
            Bản hiện tại: <strong>v{currentAppVersion}</strong>
          </div>
        </div>
        <button
          type="button"
          className="button secondary version-check-btn"
          disabled={checkingVersion}
          onClick={() => void handleCheckVersion()}
          title="Kiểm tra xem có phiên bản mới không"
        >
          <RefreshCw size={13} className={checkingVersion ? 'spin' : ''} />
          {checkingVersion ? 'Đang kiểm tra...' : 'Kiểm tra bản mới'}
        </button>
      </div>

      {versionStatus === 'latest' && (
        <div className="version-status-msg success">
          <Check size={14} /> Bạn đang dùng phiên bản mới nhất!
        </div>
      )}

      {versionStatus === 'has_update' && (
        <div className="version-update-card">
          <div className="version-update-text">
            <Sparkles size={14} color="#e6a448" />
            <span>Đã có phiên bản mới: <strong>v{latestVersion}</strong></span>
          </div>
          <button
            type="button"
            className="button primary version-update-btn"
            disabled={updatingVersion}
            onClick={() => void handleApplyUpdate()}
          >
            <RefreshCw size={13} className={updatingVersion ? 'spin' : ''} />
            {updatingVersion ? 'Đang cập nhật...' : 'Cập nhật ngay'}
          </button>
        </div>
      )}

      {versionStatus === 'error' && (
        <div className="version-status-msg error">
          Không thể kiểm tra bản mới. Vui lòng thử lại sau.
        </div>
      )}
    </section>
    {cloudEnabled && (
      <button className="account-logout" onClick={onLogout}>
        <LogOut size={16} /> {!email ? 'Rời khỏi sổ này' : 'Đăng xuất'}
      </button>
    )}
    {previewAvatar && (
      <div className="avatar-lightbox-backdrop" onClick={() => setPreviewAvatar(null)}>
        <div className="avatar-lightbox-card" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="avatar-lightbox-close"
            onClick={() => setPreviewAvatar(null)}
            title="Đóng xem ảnh"
          >
            <X size={16} />
          </button>
          <div className="avatar-lightbox-image-wrap">
            {previewAvatar.url ? (
              <img src={previewAvatar.url} alt={previewAvatar.name} className="avatar-lightbox-img" />
            ) : (
              <div
                className="avatar-lightbox-fallback"
                style={{ background: previewAvatar.color || '#257b5c' }}
              >
                {previewAvatar.initial || '?'}
              </div>
            )}
          </div>
          <div className="avatar-lightbox-name">{previewAvatar.name}</div>
        </div>
      </div>
    )}
    {/* NOTE(VI): Lý do: Form Bắt đầu sổ mới khi tài khoản chưa có sổ cá nhân bấm tạo từ trong popup Tài khoản
        Trước: Người dùng được mời không có cách nào tạo sổ cá nhân trừ khi đăng xuất tạo tài khoản khác
        Sau: Mở popup form Bắt đầu sổ mới (giống hệt màn hình khởi tạo lúc đăng ký), có nút Hủy và Tạo sổ chi tiêu
        Test: Bấm '+ Tạo sổ' trong danh sách sổ -> Hiện form Bắt đầu sổ mới -> Nhập tên 4 thành viên -> Bấm Tạo -> Sổ cá nhân được tạo và chuyển sang ngay */}
    {showCreatePersonalForm && (
      <CreatePersonalLedgerModal
        onClose={() => setShowCreatePersonalForm(false)}
        onCreate={async (name, memberNames) => {
          if (!onCreatePersonalLedger) return
          await onCreatePersonalLedger(name, memberNames)
          setShowCreatePersonalForm(false)
        }}
      />
    )}
    {/* NOTE(VI): Lý do: Tinh giản popup Chia sẻ sổ chi tiêu theo yêu cầu người dùng
        Trước: Tiêu đề dài kèm tên sổ và subtitle, có quá nhiều ghi chú giải thích bên dưới
        Sau: Tiêu đề ngắn "Chia sẻ sổ chi tiêu", bỏ tên sổ và subtitle, thông tin hướng dẫn rút gọn kèm nút icon 🔄 tạo mã mới và ô UUID
        Test: Mở modal Tài khoản -> Bấm nút Share -> Thấy popup "Chia sẻ sổ chi tiêu" tối giản, hiển thị đúng ID và nút tạo mã */}
    {sharingLedger && sharingLedger.isOwner && (
      <div
        className="avatar-lightbox-backdrop"
        style={{ zIndex: 10000 }}
        onClick={() => setSharingLedger(null)}
      >
        <div
          className="avatar-lightbox-card"
          style={{
            maxWidth: '380px',
            width: '90%',
            padding: '20px',
            alignItems: 'stretch',
            borderRadius: '16px',
            textAlign: 'left',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700, color: '#111827' }}>
              Chia sẻ sổ chi tiêu
            </h3>
            <button
              type="button"
              onClick={() => setSharingLedger(null)}
              style={{
                background: '#f3f4f6',
                border: 'none',
                borderRadius: '50%',
                width: '28px',
                height: '28px',
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
                color: '#4b5563',
              }}
              title="Đóng"
            >
              <X size={15} />
            </button>
          </div>

          <div style={{
            marginTop: '6px',
            padding: '12px',
            background: '#f0fdf4',
            border: '1px solid #bbf7d0',
            borderRadius: '8px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}>
            <p style={{ fontSize: '12.5px', color: '#166534', margin: 0, lineHeight: 1.45 }}>
              Người khác chỉ cần nhập ID này để vào sổ ngay mà <b>không cần tạo tài khoản</b>. Bấm nút 🔄 để tạo mã mới.
            </p>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <div
                role="button"
                tabIndex={0}
                title="Bấm vào ô để sao chép mã ID"
                aria-label="Sao chép mã ID"
                onClick={() => void handleCopyUuid(sharingLedger.shareCode)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') void handleCopyUuid(sharingLedger.shareCode) }}
                style={{
                  flex: 1,
                  minWidth: 0,
                  background: '#ffffff',
                  border: '1px dashed #22c55e',
                  borderRadius: '6px',
                  padding: '8px 10px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  cursor: 'pointer',
                  userSelect: 'all',
                }}
              >
                <span style={{
                  fontFamily: 'monospace',
                  fontSize: '12px',
                  fontWeight: 600,
                  color: '#15803d',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}>
                  {sharingLedger.shareCode}
                </span>
                <span style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '11px',
                  color: copiedCode ? '#16a34a' : '#6b7280',
                  fontWeight: 500,
                  flexShrink: 0,
                }}>
                  {copiedCode ? <Check size={14} /> : <Copy size={14} />}
                  {copiedCode ? 'Đã chép' : 'Chép'}
                </span>
              </div>
              {sharingLedger.isOwner && onRegenerateShareCode && (
                <button
                  type="button"
                  className="button secondary"
                  title="Tạo mã mới (đổi mã truy cập)"
                  aria-label="Tạo mã mới"
                  disabled={isRegenerating}
                  onClick={() => void handleRegenerate(sharingLedger.id)}
                  style={{
                    height: '38px',
                    width: '38px',
                    padding: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    background: '#ffffff',
                    border: '1px solid #d1d5db',
                    borderRadius: '6px',
                    cursor: isRegenerating ? 'not-allowed' : 'pointer',
                  }}
                >
                  <RefreshCw size={15} className={isRegenerating ? 'spin' : ''} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    )}
    {showRegisterModal && (
      <RegisterModal
        onClose={() => setShowRegisterModal(false)}
        onShowToast={onShowToast}
        onSuccess={(loggedEmail) => {
          setShowRegisterModal(false)
          if (onRefreshLedgers) void onRefreshLedgers(loggedEmail)
        }}
      />
    )}
  </Modal>
}

// NOTE(VI): Lý do: Modal xem chi tiết hóa đơn đã chốt kỳ khi bấm vào icon Info cạnh icon khóa
// Trước: Không có modal xem thông tin cho hóa đơn đã khóa
// Sau: Hiển thị đầy đủ thông tin: tên khoản chi, số tiền, danh mục, người trả, ngày chi, kỳ quyết toán, con dấu ĐÃ THANH TOÁN, ghi chú và danh sách chia tiền từng thành viên
// Test: Bấm icon Info trên hóa đơn đã chốt kỳ -> Modal chi tiết mở lên rõ ràng, đầy đủ thông tin; bấm Đóng để tắt
function ExpenseDetailModal({
  expense,
  members,
  periods,
  onClose,
}: {
  expense: Expense
  members: Member[]
  periods: SettlementPeriod[]
  onClose: () => void
}) {
  const payer = members.find((m) => m.id === expense.payerId)
  const Icon = categoryIcon(expense.category)
  const period = periods.find((p) => p.id === expense.periodId)
  // NOTE(VI): Lý do: Phân biệt rõ các chế độ chia tiền và chỉ hiển thị % khi hóa đơn chia theo % (làm tròn số nguyên)
  // Trước: Hiển thị (x.x%) cho tất cả các loại hóa đơn, kể cả chia đều; lặp toàn bộ expense.splits
  // Sau: Lọc activeSplits (amount > 0). Chia đều: hiện badge 'Chia đều', không hiện (%). Chia số tiền: hiện badge 'Theo số tiền', không hiện (%). Chia %: hiện badge 'Theo tỷ lệ %' và (x%) số nguyên
  // Test: Mở modal xem hóa đơn chia đều -> chỉ thấy tên và số tiền, không thấy %; hóa đơn chia theo % -> thấy % nguyên (vd 10%, 33%)
  const activeSplits = expense.splits.filter((split) => split.amount > 0)
  const isEqual = expense.splitMode === 'equal'
  const isPercent = expense.splitMode === 'percent'
  const isCustomAmount = !isEqual && !isPercent

  return (
    <Modal centered wide eyebrow="SỔ CHI TIÊU NHÓM" title="Chi tiết khoản chi" subtitle="" onClose={onClose}>
      <div style={{ display: 'grid', gap: '14px', padding: '6px 0 16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid #eeeee9', paddingBottom: '12px', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span className="expense-icon" style={{ width: '34px', height: '34px', display: 'grid', placeItems: 'center', background: '#e8f1e9', color: '#297555', borderRadius: '10px' }}>
              <Icon size={18} />
            </span>
            <div>
              <strong style={{ fontSize: '15px', color: '#202722', display: 'block' }}>{expense.title}</strong>
              <span style={{ fontSize: '11px', color: '#888f86' }}>{expense.category}</span>
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <strong style={{ fontSize: '16px', color: '#222924', display: 'block' }}>{money(expense.amount)}</strong>
            {period && period.status !== 'open' && (
              <div className="paid-stamp" style={{ transform: 'none', margin: '3px 0 0 auto', padding: '2px 7px' }}>
                <strong style={{ fontSize: '10px', color: '#c32026', fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "DM Sans", sans-serif', fontWeight: 500, letterSpacing: '0.4px' }}>ĐÃ CHỐT SỔ</strong>
              </div>
            )}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', fontSize: '12px' }}>
          <div>
            <span style={{ color: '#888f86', display: 'block', marginBottom: '2px' }}>Người đã trả</span>
            <strong>{payer?.name ?? 'Thành viên đã ngừng hoạt động'}</strong>
          </div>
          <div>
            <span style={{ color: '#888f86', display: 'block', marginBottom: '2px' }}>Ngày chi</span>
            <strong>{formatDate(expense.date)}</strong>
          </div>
          {period && (
            <div style={{ gridColumn: 'span 2' }}>
              <span style={{ color: '#888f86', display: 'block', marginBottom: '2px' }}>Kỳ chốt sổ</span>
              <span>{period.endDate ? `Từ ${formatDate(period.startDate)} đến ${formatDate(period.endDate)}` : `Từ ${formatDate(period.startDate)} đến nay`}</span>
            </div>
          )}
          {expense.note && (
            <div style={{ gridColumn: 'span 2' }}>
              <span style={{ color: '#888f86', display: 'block', marginBottom: '2px' }}>Ghi chú</span>
              <p style={{ margin: 0, color: '#444d46', background: '#f6f7f3', padding: '8px 10px', borderRadius: '7px', fontSize: '11.5px' }}>{expense.note}</p>
            </div>
          )}
        </div>

        <div style={{ borderTop: '1px solid #eeeee9', paddingTop: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, color: '#7a8179', letterSpacing: '0.3px' }}>
              PHẦN CHIA ({activeSplits.length} THÀNH VIÊN)
            </span>
            {isEqual && (
              <span style={{ fontSize: '11px', fontWeight: 600, color: '#257b5c', background: '#eaf4ee', padding: '2px 8px', borderRadius: '12px' }}>
                Chia đều
              </span>
            )}
            {isPercent && (
              <span style={{ fontSize: '11px', fontWeight: 600, color: '#257b5c', background: '#eaf4ee', padding: '2px 8px', borderRadius: '12px' }}>
                Theo tỷ lệ %
              </span>
            )}
            {isCustomAmount && (
              <span style={{ fontSize: '11px', fontWeight: 600, color: '#526056', background: '#eef0eb', padding: '2px 8px', borderRadius: '12px' }}>
                Theo số tiền
              </span>
            )}
          </div>
          <div style={{ display: 'grid', gap: '6px' }}>
            {activeSplits.map((split) => {
              const member = members.find((m) => m.id === split.memberId)
              const memberIdx = members.findIndex((m) => m.id === split.memberId)
              const percent = expense.amount > 0 ? Math.round((split.amount / expense.amount) * 100) : 0
              return (
                <div key={split.memberId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', background: '#fafbf8', borderRadius: '8px', fontSize: '12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <MemberAvatar member={member} index={memberIdx >= 0 ? memberIdx : 0} className="tiny" />
                    <span>{member?.name ?? 'Thành viên'}</span>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <strong style={{ color: '#252d28' }}>{money(split.amount)}</strong>
                    {isPercent && (
                      <small style={{ color: '#91988f', marginLeft: '6px', fontSize: '10px' }}>({percent}%)</small>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        <div className="modal-actions" style={{ marginTop: '4px' }}>
          <button type="button" className="button primary full" onClick={onClose}>
            Đóng
          </button>
        </div>
      </div>
    </Modal>
  )
}

function ExpenseModal({
  members,
  periodGuests,
  canAddGuest,
  initial,
  lastExpenseMemberIds,
  minDate,
  onAddGuest,
  onClose,
  onSave,
}: {
  members: Member[]
  periodGuests: PeriodGuest[]
  canAddGuest: boolean
  initial: Expense | null
  lastExpenseMemberIds?: string[]
  minDate?: string
  onAddGuest: (name: string) => Promise<PeriodGuest>
  onClose: () => void
  onSave: (expense: Expense) => void
}) {
  const [showExistingGuests, setShowExistingGuests] = useState(() => Boolean(initial && (
    initial.payerType === 'guest' || periodGuests.some((guest) => guest.id === initial.payerId) ||
    initial.splits.some((split) => split.participantType === 'guest' || periodGuests.some((guest) => guest.id === split.memberId))
  )))
  const participants: Member[] = [...members, ...(showExistingGuests ? periodGuests : [])]
  const [title, setTitle] = useState(initial?.title ?? '')
  const [amount, setAmount] = useState(initial?.amount ? String(initial.amount) : '')
  const [payerId, setPayerId] = useState(initial?.payerId ?? members[0]?.id ?? '')
  const [payerType, setPayerType] = useState<'member' | 'guest'>(initial?.payerType ?? 'member')
  const [showGuestActions, setShowGuestActions] = useState(false)
  const [guestName, setGuestName] = useState('')
  const [addingGuest, setAddingGuest] = useState(false)
  const [guestError, setGuestError] = useState('')
  const [date, setDate] = useState(initial?.date ?? today())
  const [category, setCategory] = useState(initial?.category ?? categories[0])
  const [note, setNote] = useState(initial?.note ?? '')

  // NOTE(VI): Lý do: Lưu danh sách người chia tiền vào localStorage để lần sau mở popup tự động chọn lại đúng những người đã chọn đợt trước
  // Trước: Nếu localStorage trống thì chọn tất cả thành viên; không fallback sang khoản chi gần nhất
  // Sau: Ưu tiên localStorage -> fallback khoản chi gần nhất trong sổ -> nếu chưa có thì chọn tất cả; khi toggle hoặc submit đều lưu ngay vào localStorage
  // Test: Thêm khoản chi chọn 3 người A, B, C -> Lưu -> Bấm "Thêm khoản chi" tiếp theo -> Thấy tự động chọn sẵn 3 người A, B, C
  const [selected, setSelected] = useState<string[]>(() => {
    if (initial) return initial.splits.map((item) => item.memberId)
    try {
      const saved = JSON.parse(localStorage.getItem('expense-split-member-ids') ?? 'null')
      if (Array.isArray(saved) && saved.length > 0) {
        const permanentIds = new Set(members.map((member) => member.id))
        const persistentMemberIds = saved.filter((id): id is string => typeof id === 'string' && permanentIds.has(id))
        const savedIds = new Set(persistentMemberIds)
        const remembered = participants.filter((member) => savedIds.has(member.id)).map((member) => member.id)
        try { localStorage.setItem('expense-split-member-ids', JSON.stringify(persistentMemberIds)) } catch { /* Existing guest ids are ignored if storage is unavailable. */ }
        if (remembered.length > 0) return remembered
      }
    } catch { /* Use fallback if local storage is unavailable. */ }
    if (lastExpenseMemberIds && lastExpenseMemberIds.length > 0) {
      const fallbackIds = new Set(lastExpenseMemberIds)
      const remembered = participants.filter((member) => fallbackIds.has(member.id)).map((member) => member.id)
      if (remembered.length > 0) return remembered
    }
    return members.map((member) => member.id)
  })

  // NOTE(VI): Lý do: Mặc định chọn "Chia đều" khi thêm khoản chi mới theo yêu cầu người dùng
  // Trước: const [splitMode, setSplitMode] = useState<'equal' | 'custom'>(initial?.splitMode === 'equal' ? 'equal' : 'custom') -> khi initial null ra false, bị chọn "Tùy chỉnh số tiền"
  // Sau: initial ? (initial.splitMode === 'equal' ? 'equal' : 'custom') : 'equal' -> khi thêm mới luôn chọn "Chia đều"
  // Test: Bấm "Thêm khoản chi" -> Nút "Chia đều" sáng xanh, phần nhập tùy chỉnh/phần trăm bị ẩn
  const [splitMode, setSplitMode] = useState<'equal' | 'custom'>(initial ? (initial.splitMode === 'equal' ? 'equal' : 'custom') : 'equal')
  const [custom, setCustom] = useState<Record<string, string>>(Object.fromEntries(initial?.splits.map((item) => [item.memberId, String(item.amount)]) ?? []))
  // NOTE(VI): Lý do: Mặc định chọn chia theo % khi tùy chỉnh số tiền theo yêu cầu người dùng
  // Trước: const [splitByPercent, setSplitByPercent] = useState(() => initial ? initial.splitMode === 'percent' : false) -> false khi tạo mới
  // Sau: useState(() => initial ? initial.splitMode === 'percent' : true) -> true khi tạo mới
  // Test: Bấm "Thêm khoản chi" -> chuyển sang "Tùy chỉnh số tiền" -> Nút gạt "Chia theo %" ở trạng thái bật ON sẵn
  const [splitByPercent, setSplitByPercent] = useState(() => initial ? initial.splitMode === 'percent' : true)
  const [percentages, setPercentages] = useState<Record<string, string>>(() => {
    const splits = initial?.splits ?? []
    if (!initial || initial.amount <= 0 || !splits.length) return {}
    const values: Record<string, string> = {}
    let assigned = 0
    splits.forEach((item, index) => {
      const value = index === splits.length - 1 ? 100 - assigned : Number((item.amount / initial.amount * 100).toFixed(4))
      values[item.memberId] = String(Number(value.toFixed(4)))
      assigned += value
    })
    return values
  })
  const numericAmount = Math.round(Number(amount.replace(/[,.\s]/g, '')))
  const equal = equalSplits(numericAmount || 0, selected)
  const customTotal = selected.reduce((sum, memberId) => sum + Math.round(Number((custom[memberId] ?? '0').replace(/[,.\s]/g, ''))), 0)
  const percentTotal = selected.reduce((sum, memberId) => sum + (Number((percentages[memberId] ?? '0').replace(',', '.')) || 0), 0)
  const percentagesValid = Math.round(percentTotal * 100) === 10000
  const percentSplits = selected.map((memberId, index) => {
    const amount = percentagesValid && index === selected.length - 1
      ? numericAmount - selected.slice(0, index).reduce((sum, id) => sum + Math.round(numericAmount * (Number((percentages[id] ?? '0').replace(',', '.')) || 0) / 100), 0)
      : Math.round(numericAmount * (Number((percentages[memberId] ?? '0').replace(',', '.')) || 0) / 100)
    return { memberId, amount }
  })
  const customPercentTotal = percentSplits.reduce((sum, item) => sum + item.amount, 0)
  const splitTotal = splitMode === 'equal' ? numericAmount : splitByPercent ? customPercentTotal : customTotal
  // NOTE(VI): Lý do: Cho phép lưu ngày chi cũ hơn ngày mở kỳ (trường hợp quên ghi ngay hôm trước), hiển thị chú ý màu vàng nhưng KHÔNG chặn lưu
  // Trước: Chặn lưu bằng isDateInvalid và min={minDate}
  // Sau: Bỏ chặn minDate và isDateInvalid, hiển thị chú ý nhẹ nhàng và vẫn cho lưu bình thường
  // Test: Chọn ngày hôm qua hoặc ngày trước ngày mở kỳ -> xuất hiện chú ý vàng nhưng nút "Lưu khoản chi" vẫn bấm lưu thành công
  const isDateBeforePeriod = Boolean(minDate && date < minDate)
  const splitIsValid = splitMode === 'equal' || (splitByPercent ? percentagesValid : splitTotal === numericAmount)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const rawSplits = splitMode === 'equal' ? equal : splitByPercent ? percentSplits : selected.map((memberId) => ({ memberId, amount: Math.round(Number((custom[memberId] ?? '0').replace(/[,.\s]/g, ''))) }))
    const splits = rawSplits.map((split) => ({ ...split, participantType: periodGuests.some((guest) => guest.id === split.memberId) ? 'guest' as const : 'member' as const }))
    if (!title.trim() || numericAmount < 1 || !selected.length || !splitIsValid) return
    const finalSplitMode: 'equal' | 'custom' | 'percent' = splitMode === 'equal' ? 'equal' : splitByPercent ? 'percent' : 'custom'
    try {
      const permanentMemberIds = new Set(members.map((member) => member.id))
      localStorage.setItem('expense-split-member-ids', JSON.stringify(selected.filter((id) => permanentMemberIds.has(id))))
    } catch { /* ignore */ }
    onSave({ id: initial?.id ?? makeId(), title: title.trim(), amount: numericAmount, payerId, payerType, date, category, note: note.trim(), splitMode: finalSplitMode, splits, periodId: initial?.periodId ?? null, createdAt: initial?.createdAt, updatedAt: new Date().toISOString() })
  }
  const updateSelected = (next: string[]) => {
    setSelected(next)
    try {
      const permanentMemberIds = new Set(members.map((member) => member.id))
      localStorage.setItem('expense-split-member-ids', JSON.stringify(next.filter((id) => permanentMemberIds.has(id))))
    } catch { /* Selection remains available for this entry. */ }
  }
  const toggleMember = (memberId: string) => updateSelected(selected.includes(memberId) ? selected.filter((id) => id !== memberId) : [...selected, memberId])
  const setPercent = (memberId: string, value: string) => setPercentages((current) => ({ ...current, [memberId]: value.replace(',', '.').replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1') }))
  async function handleAddGuest() {
    if (!guestName.trim() || addingGuest) return
    setAddingGuest(true)
    setGuestError('')
    try {
      const guest = await onAddGuest(guestName)
      setShowExistingGuests(true)
      updateSelected([...new Set([...selected, guest.id])])
      setGuestName('')
      setShowGuestActions(false)
    } catch (error) {
      setGuestError(error instanceof Error ? error.message : 'Không thể thêm khách kỳ này.')
    } finally {
      setAddingGuest(false)
    }
  }
  return <><Modal centered wide eyebrow={null} title={initial ? 'Sửa khoản chi' : 'Thêm khoản chi'} subtitle="" onClose={onClose}><form onSubmit={submit} className="expense-form">
    <label>Tên khoản chi<input autoFocus placeholder="Ví dụ: Bữa tối ngày đầu" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={100} /></label>
    <div className="form-two"><label>Số tiền<span className="input-suffix"><input inputMode="numeric" placeholder="0" value={amount ? new Intl.NumberFormat('vi-VN').format(Number(amount.replace(/[,.\s]/g, ''))) : ''} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} required /><b>₫</b></span></label><label>Ngày chi<input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />{isDateBeforePeriod && <span className="date-hint">Chú ý: Ngày chi trước ngày mở kỳ ({minDate && formatDate(minDate)}), vẫn được lưu vào kỳ này.</span>}</label></div>
    <div className="form-two"><label>Người đã trả<select value={payerId} onChange={(e) => { setPayerId(e.target.value); setPayerType(periodGuests.some((guest) => guest.id === e.target.value) ? 'guest' : 'member') }}><optgroup label="Thành viên nhóm">{members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</optgroup>{showExistingGuests && periodGuests.length > 0 && <optgroup label="Khách kỳ này">{periodGuests.map((guest) => <option key={guest.id} value={guest.id}>{guest.name} (khách)</option>)}</optgroup>}</select></label><label>Danh mục<select value={category} onChange={(e) => setCategory(e.target.value)}>{categories.map((item) => <option key={item}>{item}</option>)}</select></label></div>
    <div className="form-label-row"><span>Chia cho ai?</span>{canAddGuest && <button type="button" className="text-button inline" onClick={() => {
      if (periodGuests.length > 0 && !showExistingGuests) setShowExistingGuests(true)
      else { setGuestError(''); setShowGuestActions(true) }
    }}>{periodGuests.length > 0 && !showExistingGuests ? 'Hiện khách' : '+ Thêm khách'}</button>}</div>
    <div className="member-chips">{participants.map((member, index) => <button type="button" key={member.id} className={`member-chip ${selected.includes(member.id) ? 'selected' : ''}`} onClick={() => toggleMember(member.id)}><MemberAvatar member={member} index={index} className="tiny" />{member.isTemporary ? `${member.name} (khách)` : member.name}{selected.includes(member.id) && <Check size={13} />}</button>)}</div>
    <div className="split-toggle"><button type="button" className={splitMode === 'equal' ? 'selected' : ''} onClick={() => setSplitMode('equal')}>Chia đều</button><button type="button" className={splitMode === 'custom' ? 'selected' : ''} onClick={() => setSplitMode('custom')}>Tùy chỉnh số tiền</button></div>
    {splitMode === 'custom' && <div className="custom-splits"><div className="custom-splits-header"><label className="percentage-toggle ios-switch-wrap"><input type="checkbox" className="ios-switch-input" checked={splitByPercent} onChange={(event) => setSplitByPercent(event.target.checked)} /><span className="ios-switch-slider" aria-hidden="true" /><span className="percentage-toggle-label">Chia theo %</span></label>{splitByPercent && <small>Tổng phải bằng 100%</small>}</div>{participants.filter((member) => selected.includes(member.id)).map((member) => {
      const splitAmount = percentSplits.find((item) => item.memberId === member.id)?.amount ?? 0
      return <label className="custom-split-row" key={member.id}><span>{member.name}</span>{splitByPercent ? <span className="split-input-pair"><input aria-label={`Tỷ lệ chia của ${member.name}`} inputMode="decimal" placeholder="%" value={percentages[member.id] ?? ''} onChange={(event) => setPercent(member.id, event.target.value)} /><input aria-label={`Số tiền của ${member.name}`} placeholder="VND" value={numericAmount ? new Intl.NumberFormat('vi-VN').format(splitAmount) : ''} readOnly /></span> : <input className="custom-amount-input" aria-label={`Số tiền của ${member.name}`} inputMode="numeric" placeholder="VND" value={custom[member.id] ? new Intl.NumberFormat('vi-VN').format(Number(custom[member.id].replace(/[,.\s]/g, ''))) : ''} onChange={(event) => setCustom({ ...custom, [member.id]: event.target.value.replace(/\D/g, '') })} />}</label>
    })}</div>}
    <div className={`split-summary ${!splitIsValid ? 'invalid' : ''}`}><span>{splitMode === 'custom' && splitByPercent ? 'Tổng tỷ lệ' : 'Tổng phần chia'}</span><strong>{splitMode === 'custom' && splitByPercent ? `${Number(percentTotal.toFixed(2))}%` : money(splitTotal || 0)}{!splitIsValid && <small>{splitByPercent ? ' · Cần đủ 100%' : ` · Cần khớp ${money(numericAmount || 0)}`}</small>}</strong></div>
    <label>Ghi chú <span className="optional">(không bắt buộc)</span><textarea rows={2} maxLength={400} placeholder="Thêm thông tin nếu cần..." value={note} onChange={(e) => setNote(e.target.value)} /></label>
    <div className="modal-actions"><button type="button" className="button secondary" onClick={onClose}>Hủy</button><button className="button primary" disabled={!title.trim() || numericAmount < 1 || !selected.length || !splitIsValid}><Check size={16} /> Lưu khoản chi</button></div>
  </form></Modal>{showGuestActions && canAddGuest && <div className="guest-add-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowGuestActions(false) }} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setShowGuestActions(false) } }}><section className="guest-add-dialog" role="dialog" aria-modal="true" aria-labelledby="guest-add-title"><div className="guest-add-heading"><h2 id="guest-add-title">Thêm khách kỳ này</h2><button type="button" className="icon-button" aria-label="Đóng" onClick={() => setShowGuestActions(false)}><X size={18} /></button></div><p>Khách sẽ chỉ tham gia kỳ đang mở.</p><div className="period-guest-popup-content"><label>Tên khách<input autoFocus aria-label="Tên khách kỳ này" value={guestName} onChange={(event) => setGuestName(event.target.value)} maxLength={60} placeholder="Ví dụ: A" onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void handleAddGuest() } }} /></label>{guestError && <div className="form-error">{guestError}</div>}<div className="modal-actions"><button type="button" className="button secondary" onClick={() => setShowGuestActions(false)}>Hủy</button><button type="button" className="button primary" disabled={!guestName.trim() || addingGuest} onClick={() => void handleAddGuest()}>{addingGuest ? 'Đang thêm…' : 'Thêm khách'}</button></div></div></section></div>}</>
}

// NOTE(VI): Lý do: Khóa cuộn nền bên dưới và đồng bộ khung hiển thị của tất cả popup theo Visual Viewport trên iPhone/mobile khi bàn phím ảo bật lên
// Trước: Khi bấm "+ Thêm khoản chi" (hoặc sửa/thêm tên thành viên ở popup Tài khoản), ô input có autoFocus làm bàn phím iOS bật lên và đẩy dịch Layout Viewport lên trên, khiến nửa đầu popup (tiêu đề + ô nhập đang có con trỏ) bị đẩy khuất lên khỏi mép trên màn hình, chỉ nhìn thấy phần cuối popup
// Sau:
// 1. Neo trực tiếp .modal-backdrop và giới hạn chiều cao .modal-card theo window.visualViewport (vùng hiển thị thực tế phía trên bàn phím ảo)
// 2. Khi mở popup hoặc khi con trỏ ở ô đầu popup (như "Tên khoản chi"), cố định card.scrollTop = 0 để luôn hiển thị đúng đầu popup ngay chỗ con trỏ
// 3. Khi người dùng bấm vào các ô nhập ở phía dưới (như Ghi chú, Tùy chỉnh %, Thêm/Sửa thành viên), tự động cuộn bên trong card vừa đủ để ô đang nhập luôn hiện rõ phía trên bàn phím
// Test: Mở "+ Thêm khoản chi" trên điện thoại -> bàn phím hiện lên nhưng popup hiển thị ngay phần đầu (tiêu đề Thêm khoản chi + ô Tên khoản chi đang có con trỏ); bấm xuống ô Ghi chú hoặc mở các popup khác (Tài khoản, Xác nhận đã trả...) đều hiển thị chuẩn chỗ con trỏ
let activeModalLockCount = 0
let lockedWindowScrollY = 0

function Modal({ title, subtitle, onClose, children, centered = false, wide = false, eyebrow = 'SỔ CHI TIÊU NHÓM', className = '', hideHeader = false }: { title: string; subtitle: string; onClose: () => void; children: React.ReactNode; centered?: boolean; wide?: boolean; eyebrow?: string | null; className?: string; hideHeader?: boolean }) {
  const backdropRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useLayoutEffect(() => {
    const handler = (event: KeyboardEvent) => { if (event.key === 'Escape') onCloseRef.current() }
    window.addEventListener('keydown', handler)

    if (activeModalLockCount === 0) {
      lockedWindowScrollY = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0
      document.documentElement.style.overflow = 'hidden'
      document.documentElement.style.overscrollBehavior = 'none'
      document.body.style.overflow = 'hidden'
      document.body.style.overscrollBehavior = 'none'
      document.body.style.position = 'fixed'
      document.body.style.top = `-${lockedWindowScrollY}px`
      document.body.style.left = '0'
      document.body.style.right = '0'
      document.body.style.width = '100%'
    }
    activeModalLockCount += 1

    const backdrop = backdropRef.current
    const card = cardRef.current
    if (card) {
      card.scrollTop = 0
    }

    const timerIds: number[] = []
    const clearScheduledTimers = () => {
      while (timerIds.length > 0) {
        const id = timerIds.pop()
        if (id !== undefined) window.clearTimeout(id)
      }
    }

    const syncModalViewport = (ensureFocusVisible = false) => {
      const currentBackdrop = backdropRef.current
      const currentCard = cardRef.current
      if (!currentBackdrop || !currentCard) return

      if (window.scrollY !== 0 || window.pageYOffset !== 0) {
        window.scrollTo(0, 0)
      }

      const vv = window.visualViewport
      const vvTop = vv ? Math.max(0, vv.offsetTop) : 0
      const vvHeight = vv ? vv.height : window.innerHeight
      const isKeyboardOpen = window.innerHeight - vvHeight > 100

      currentBackdrop.style.top = `${vvTop}px`
      currentBackdrop.style.height = `${vvHeight}px`
      currentBackdrop.style.bottom = 'auto'
      currentBackdrop.style.paddingBottom = isKeyboardOpen ? '10px' : ''

      const backdropStyle = window.getComputedStyle(currentBackdrop)
      const padTop = parseFloat(backdropStyle.paddingTop) || 14
      const padBottom = parseFloat(backdropStyle.paddingBottom) || 14
      const availableCardHeight = Math.max(180, Math.min(740, vvHeight - padTop - padBottom))
      currentCard.style.maxHeight = `${availableCardHeight}px`

      if (ensureFocusVisible) {
        const activeEl = document.activeElement
        if (
          activeEl instanceof HTMLElement &&
          currentCard.contains(activeEl) &&
          (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT')
        ) {
          const cardRect = currentCard.getBoundingClientRect()
          const elRect = activeEl.getBoundingClientRect()
          const elOffsetTopInCard = (elRect.top - cardRect.top) + currentCard.scrollTop

          if (elOffsetTopInCard < 150) {
            currentCard.scrollTop = 0
          } else if (elRect.top < cardRect.top + 20) {
            currentCard.scrollTop = Math.max(0, currentCard.scrollTop - (cardRect.top + 28 - elRect.top))
          } else if (elRect.bottom > cardRect.bottom - 16) {
            currentCard.scrollTop = currentCard.scrollTop + (elRect.bottom - (cardRect.bottom - 24))
          }
        }
      }
    }

    const scheduleViewportSync = (ensureFocusVisible: boolean) => {
      clearScheduledTimers()
      syncModalViewport(ensureFocusVisible)
      const delays = [40, 120, 240, 380]
      for (const delay of delays) {
        timerIds.push(window.setTimeout(() => syncModalViewport(ensureFocusVisible), delay))
      }
    }

    scheduleViewportSync(true)

    const handleViewportChange = () => syncModalViewport(true)
    const handleFocusIn = () => scheduleViewportSync(true)
    const handleFocusOut = () => scheduleViewportSync(false)

    const vv = window.visualViewport
    vv?.addEventListener('resize', handleViewportChange)
    vv?.addEventListener('scroll', handleViewportChange)
    window.addEventListener('resize', handleViewportChange)
    card?.addEventListener('focusin', handleFocusIn)
    card?.addEventListener('focusout', handleFocusOut)

    let lastTouchY = 0

    const findScrollableParent = (target: EventTarget | null): HTMLElement | null => {
      const currentCard = cardRef.current
      if (!currentCard || !(target instanceof HTMLElement) || !currentCard.contains(target)) return null
      let el: HTMLElement | null = target
      while (el && el !== currentCard.parentElement) {
        if (el.scrollHeight > el.clientHeight + 1) {
          const style = window.getComputedStyle(el)
          if (style.overflowY === 'auto' || style.overflowY === 'scroll' || el.tagName === 'TEXTAREA') {
            return el
          }
        }
        el = el.parentElement
      }
      return null
    }

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        lastTouchY = e.touches[0].clientY
      }
    }

    const handleTouchMove = (e: TouchEvent) => {
      const scrollable = findScrollableParent(e.target)
      if (!scrollable) {
        if (e.cancelable) e.preventDefault()
        return
      }
      if (e.touches.length !== 1) return
      const currentY = e.touches[0].clientY
      const deltaY = currentY - lastTouchY
      lastTouchY = currentY
      const atTop = scrollable.scrollTop <= 0
      const atBottom = scrollable.scrollTop + scrollable.clientHeight >= scrollable.scrollHeight - 1
      if ((deltaY > 0 && atTop) || (deltaY < 0 && atBottom)) {
        if (e.cancelable) e.preventDefault()
      }
    }

    const handleWheel = (e: WheelEvent) => {
      const scrollable = findScrollableParent(e.target)
      if (!scrollable) {
        if (e.cancelable) e.preventDefault()
        return
      }
      const atTop = scrollable.scrollTop <= 0
      const atBottom = scrollable.scrollTop + scrollable.clientHeight >= scrollable.scrollHeight - 1
      if ((e.deltaY < 0 && atTop) || (e.deltaY > 0 && atBottom)) {
        if (e.cancelable) e.preventDefault()
      }
    }

    if (backdrop) {
      backdrop.addEventListener('touchstart', handleTouchStart, { passive: true })
      backdrop.addEventListener('touchmove', handleTouchMove, { passive: false })
      backdrop.addEventListener('wheel', handleWheel, { passive: false })
    }

    return () => {
      clearScheduledTimers()
      window.removeEventListener('keydown', handler)
      vv?.removeEventListener('resize', handleViewportChange)
      vv?.removeEventListener('scroll', handleViewportChange)
      window.removeEventListener('resize', handleViewportChange)
      card?.removeEventListener('focusin', handleFocusIn)
      card?.removeEventListener('focusout', handleFocusOut)
      if (backdrop) {
        backdrop.removeEventListener('touchstart', handleTouchStart)
        backdrop.removeEventListener('touchmove', handleTouchMove)
        backdrop.removeEventListener('wheel', handleWheel)
      }
      activeModalLockCount = Math.max(0, activeModalLockCount - 1)
      if (activeModalLockCount === 0) {
        document.documentElement.style.overflow = ''
        document.documentElement.style.overscrollBehavior = ''
        document.body.style.overflow = ''
        document.body.style.overscrollBehavior = ''
        document.body.style.position = ''
        document.body.style.top = ''
        document.body.style.left = ''
        document.body.style.right = ''
        document.body.style.width = ''
        window.scrollTo(0, lockedWindowScrollY)
      }
    }
  }, [])

  return <div ref={backdropRef} className={`modal-backdrop ${centered ? 'centered-backdrop' : ''} ${className}`} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><section ref={cardRef} className={`modal-card ${centered ? 'centered-modal' : ''} ${wide ? 'wide-modal' : ''}`}>{!hideHeader && <div className="modal-heading"><div>{eyebrow && <span className="eyebrow">{eyebrow}</span>}<h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button className="icon-button" onClick={onClose} aria-label="Đóng"><X size={18} /></button></div>}{children}</section></div>
}
