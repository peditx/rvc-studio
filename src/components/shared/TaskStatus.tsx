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
  const {tr} = useI18n();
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
      {task?.logTail ? (
        <pre dir="ltr" className="max-h-52 overflow-auto whitespace-pre-wrap rounded-md bg-zinc-50 dark:bg-[#09090B] p-3 font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
          {task.logTail}
        </pre>
      ) : null}
    </div>
  );
}
