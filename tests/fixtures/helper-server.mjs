// A helper that starts two detached children, one keeping the session marker and one without it, prints
// their pids and stays up.
import { spawn } from 'node:child_process'

const idle = ['-e', 'setInterval(() => {}, 1 << 30)']
const marked = spawn(process.execPath, idle, { detached: true, stdio: 'ignore' })
const env = { ...process.env }
delete env.MOLY_AGENT_GROUP_ID
const scrubbed = spawn(process.execPath, idle, { detached: true, stdio: 'ignore', env })
process.stdout.write(`${marked.pid},${scrubbed.pid}\n`)
setInterval(() => {}, 1 << 30)
