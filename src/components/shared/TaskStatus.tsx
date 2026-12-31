import React, {useEffect, useState} from 'react';
import {rvcBackendBridge} from '../../bridges/rvcBackendBridge';
import {useI18n} from '../../i18n/translations';
import {TaskInfo} from '../../types/rvc';

export function useTask(key: string): TaskInfo | undefined {
  const [task, setTask] = useState<TaskInfo>();
  useEffect(() => {
    let active = true;
    let timer: number;
    const poll = async () => {
      const res = await rvcBackendBridge.tasks();
      if (!active) return;
      if (res.accepted) setTask(res.payloadPreview?.tasks[key]);
      timer = window.setTimeout(() => void poll(), 2000);
    };
    setTask(undefined);
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [key]);
  return task;
}

export function TaskStatus({task}: {task: TaskInfo | undefined}) {
  const {locale, tr} = useI18n();
  const taskMessage = locale === 'fa' ? task?.messageFa : task?.messageEn;
  const labels = {
    running: tr('Running…', 'در حال اجرا…'),
    succeeded: tr('Finished', 'پایان یافت'),
    failed: tr('Failed', 'ناموفق'),
    cancelled: tr('Cancelled', 'لغو شد'),
  };
  return (
    <div className="space-y-2" aria-live="polite">
      <p className={`text-xs font-medium ${task?.state === 'failed' ? 'text-red-600 dark:text-red-400' : 'text-zinc-700 dark:text-zinc-300'}`}>
        {task ? labels[task.state] : tr('No job has run yet', 'هنوز کاری اجرا نشده است')}
      </p>
      {taskMessage ? (
        <p className="rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-[11px] leading-relaxed text-red-700 dark:text-red-300">
          {taskMessage}
        </p>
      ) : null}
      {task?.progress && (task.progress.stageLabel || task.progress.epoch != null || task.progress.percent != null) ? (
        <div className="space-y-1">
          <p className="text-[11px] text-zinc-600 dark:text-zinc-400">
            {task.progress.stageLabel
              ? `${tr('Stage', 'مرحله')} ${task.progress.stageIndex ?? ''}/${task.progress.stageCount ?? ''}: ${task.progress.stageLabel}`
              : ''}
            {task.progress.epoch != null
              ? ` · ${tr('Epoch', 'ایپاک')} ${task.progress.epoch}${task.progress.epochPercent != null ? ` (${Math.round(task.progress.epochPercent)}%)` : ''}`
              : ''}
            {task.progress.current != null && task.progress.total != null
              ? ` · ${task.progress.current}/${task.progress.total}`
              : ''}
            {task.progress.detail ? ` · ${task.progress.detail}` : ''}
          </p>
          {(task.progress.overallPercent ?? task.progress.percent) != null ? (
            <div className="h-1.5 rounded bg-zinc-200 dark:bg-[#242429] overflow-hidden" dir="ltr">
              <div
                className="h-full bg-[#DC4433] transition-all"
                style={{width: `${Math.min(100, Math.max(0, task.progress.overallPercent ?? task.progress.percent ?? 0))}%`}}
              />
            </div>
          ) : null}
          {task.progress.results?.length ? (
            <ul className="max-h-32 overflow-auto space-y-0.5 text-[11px]">
              {task.progress.results.map((entry) => (
                <li key={entry.input} className={entry.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                  <span dir="ltr" className="font-mono">{entry.relativePath}</span>
                  {entry.ok ? ` — ${tr('done', 'انجام شد')}` : ` — ${entry.error}`}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {task?.logTail ? (
        <pre dir="ltr" className="max-h-52 overflow-auto whitespace-pre-wrap rounded-md bg-zinc-50 dark:bg-[#09090B] p-3 font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
          {task.logTail}
        </pre>
      ) : null}
    </div>
  );
}
