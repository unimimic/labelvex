import type { JSX } from 'react'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import type { PendingTransferDialog } from '@renderer/hooks/useFileTransfer'

interface TransferConfirmDialogProps {
  pendingTransfer: PendingTransferDialog | null
  isTransferring: boolean
  onClose: () => void
  onConfirm: () => void
}

export function TransferConfirmDialog({
  pendingTransfer,
  isTransferring,
  onClose,
  onConfirm
}: TransferConfirmDialogProps): JSX.Element {
  return (
    <Dialog
      open={Boolean(pendingTransfer)}
      onOpenChange={(open) => {
        if (!open && !isTransferring) {
          onClose()
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {pendingTransfer?.mode === 'move' ? '確認移動檔案' : '確認複製檔案'}
          </DialogTitle>
          <DialogDescription>
            {pendingTransfer
              ? `確定要${pendingTransfer.mode === 'move' ? '移動' : '複製'} ${
                  pendingTransfer.pairs.length
                } 個圖片檔案（含對應標註 JSON）至指定目標資料夾嗎？`
              : ''}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={isTransferring} onClick={onClose}>
            取消
          </Button>
          <Button
            variant={pendingTransfer?.mode === 'move' ? 'destructive' : 'default'}
            disabled={isTransferring}
            onClick={onConfirm}
          >
            {isTransferring
              ? '處理中...'
              : pendingTransfer?.mode === 'move'
                ? '確定移動'
                : '確定複製'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
