{{- define "lr.name" -}}{{ .Release.Name }}{{- end }}
{{- define "lr.labels" -}}
app.kubernetes.io/name: lead-router
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end }}
{{- define "lr.selector" -}}
app.kubernetes.io/name: lead-router
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end }}
{{- define "lr.image" -}}{{ .repository }}:{{ .tag }}{{- end }}
{{- define "lr.secretName" -}}{{ .Values.existingSecret | default (printf "%s-secrets" .Release.Name) }}{{- end }}

{{- define "lr.databaseUrl" -}}
{{- if .Values.dev.enabled -}}
postgresql://postgres:{{ .Values.dev.postgres.password }}@{{ .Release.Name }}-postgres:5432/leadrouter?schema=lead_router
{{- else -}}
{{ required "externalDatabaseUrl is required when dev.enabled=false" .Values.externalDatabaseUrl }}
{{- end -}}
{{- end }}
{{- define "lr.redisUrl" -}}
{{- if .Values.dev.enabled -}}redis://{{ .Release.Name }}-redis:6379{{- else -}}{{ required "externalRedisUrl is required when dev.enabled=false" .Values.externalRedisUrl }}{{- end -}}
{{- end }}

{{/* Environment shared by web, worker, the migrations and the smoke test. */}}
{{- define "lr.env" -}}
envFrom:
  - configMapRef: { name: {{ .Release.Name }}-config }
  - secretRef: { name: {{ include "lr.secretName" . }} }
{{- end }}

{{/* Runs `prisma migrate deploy` before the container starts. Prisma takes an advisory lock, so pods can race. */}}
{{- define "lr.migrateInit" -}}
- name: migrate
  image: {{ include "lr.image" .Values.images.worker }}
  imagePullPolicy: {{ .Values.images.worker.pullPolicy }}
  workingDir: /app/packages/db
  args: ["node_modules/prisma/build/index.js", "migrate", "deploy"]
  {{- include "lr.env" . | nindent 2 }}
  securityContext: {{- include "lr.containerSecurity" . | nindent 4 }}
  volumeMounts: [{ name: tmp, mountPath: /tmp }]
{{- end }}

{{- define "lr.podSecurity" -}}
runAsNonRoot: true
runAsUser: 65532
runAsGroup: 65532
fsGroup: 65532
seccompProfile: { type: RuntimeDefault }
{{- end }}
{{- define "lr.containerSecurity" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities: { drop: ["ALL"] }
{{- end }}
