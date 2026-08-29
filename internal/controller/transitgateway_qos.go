package controller

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	rt "github.com/ianunruh/kmc/internal/router"
)

const maxNetemDelay = 10 * time.Second

// netemTimePattern matches tc-netem TIME: integer or decimal with us/ms/s.
var netemTimePattern = regexp.MustCompile(`^(?i)([0-9]+(\.[0-9]+)?)(us|ms|s)$`)

func parseNetemTime(s string) (time.Duration, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, nil
	}
	if !netemTimePattern.MatchString(s) {
		return 0, fmt.Errorf("invalid duration %q (use us, ms, or s)", s)
	}
	d, err := time.ParseDuration(strings.ToLower(s))
	if err != nil {
		return 0, fmt.Errorf("invalid duration %q: %w", s, err)
	}
	if d < 0 {
		return 0, fmt.Errorf("duration must be >= 0")
	}
	if d > maxNetemDelay {
		return 0, fmt.Errorf("duration %s exceeds 10s", d)
	}
	return d, nil
}

func normalizeNetemTime(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

func qosPairKey(a, b string) string {
	a = strings.TrimSpace(a)
	b = strings.TrimSpace(b)
	if a > b {
		a, b = b, a
	}
	return a + "/" + b
}

func validateTransitGatewayQoS(q *kmcv1alpha1.TransitGatewayQoS, attNames map[string]struct{}) error {
	if q == nil {
		return nil
	}
	d, err := parseNetemTime(q.Delay)
	if err != nil {
		return fmt.Errorf("spec.qos.delay: %w", err)
	}
	j, err := parseNetemTime(q.Jitter)
	if err != nil {
		return fmt.Errorf("spec.qos.jitter: %w", err)
	}
	if j > 0 && d == 0 {
		return fmt.Errorf("spec.qos.jitter requires spec.qos.delay")
	}
	seenPair := map[string]struct{}{}
	for i, p := range q.Paths {
		if len(p.Attachments) != 2 {
			return fmt.Errorf("spec.qos.paths[%d].attachments must list exactly two names", i)
		}
		a := strings.TrimSpace(p.Attachments[0])
		b := strings.TrimSpace(p.Attachments[1])
		if a == "" || b == "" {
			return fmt.Errorf("spec.qos.paths[%d].attachments must be non-empty", i)
		}
		if a == b {
			return fmt.Errorf("spec.qos.paths[%d].attachments must name two different attachments", i)
		}
		if _, ok := attNames[a]; !ok {
			return fmt.Errorf("spec.qos.paths[%d].attachments: %q is not an attachment name", i, a)
		}
		if _, ok := attNames[b]; !ok {
			return fmt.Errorf("spec.qos.paths[%d].attachments: %q is not an attachment name", i, b)
		}
		key := qosPairKey(a, b)
		if _, ok := seenPair[key]; ok {
			return fmt.Errorf("spec.qos.paths: duplicate pair %s", key)
		}
		seenPair[key] = struct{}{}
		if strings.TrimSpace(p.Delay) == "" {
			return fmt.Errorf("spec.qos.paths[%d].delay is required", i)
		}
		pd, err := parseNetemTime(p.Delay)
		if err != nil {
			return fmt.Errorf("spec.qos.paths[%d].delay: %w", i, err)
		}
		pj, err := parseNetemTime(p.Jitter)
		if err != nil {
			return fmt.Errorf("spec.qos.paths[%d].jitter: %w", i, err)
		}
		if pj > 0 && pd == 0 {
			return fmt.Errorf("spec.qos.paths[%d].jitter requires a non-zero delay", i)
		}
	}
	return nil
}

type qosHop struct {
	delay  string
	jitter string
	// explicit is true when a path entry exists (including delay 0, which
	// overrides the default so this pair is unshaped).
	explicit bool
}

func lookupQoSHop(q *kmcv1alpha1.TransitGatewayQoS, from, to string) qosHop {
	if q == nil {
		return qosHop{}
	}
	want := qosPairKey(from, to)
	for _, p := range q.Paths {
		if len(p.Attachments) != 2 {
			continue
		}
		if qosPairKey(p.Attachments[0], p.Attachments[1]) != want {
			continue
		}
		return qosHop{
			delay:    normalizeNetemTime(p.Delay),
			jitter:   normalizeNetemTime(p.Jitter),
			explicit: true,
		}
	}
	return qosHop{}
}

func qosForPolicy(tgw *kmcv1alpha1.TransitGateway, attName string) *rt.PolicyTransitQoS {
	if tgw == nil || tgw.Spec.QoS == nil {
		return nil
	}
	q := tgw.Spec.QoS
	defaultDelay := ""
	if d, err := parseNetemTime(q.Delay); err == nil && d > 0 {
		defaultDelay = normalizeNetemTime(q.Delay)
	}
	defaultJitter := ""
	if defaultDelay != "" {
		if j, err := parseNetemTime(q.Jitter); err == nil && j > 0 {
			defaultJitter = normalizeNetemTime(q.Jitter)
		}
	}

	var rules []rt.PolicyTransitQoSRule
	for i := range tgw.Status.Attachments {
		other := tgw.Status.Attachments[i]
		if other.Name == attName || !other.Ready {
			continue
		}
		hop := lookupQoSHop(q, attName, other.Name)
		if !hop.explicit {
			// Unspecified pair uses the default qdisc; no per-dst rule.
			continue
		}
		delay := hop.delay
		if d, err := parseNetemTime(delay); err != nil || d == 0 {
			delay = ""
		}
		jitter := hop.jitter
		if delay == "" {
			jitter = ""
		} else if j, err := parseNetemTime(jitter); err != nil || j == 0 {
			jitter = ""
		}
		dests := make([]string, 0, len(other.Prefixes)+1)
		for _, p := range other.Prefixes {
			p = strings.TrimSpace(p)
			if p != "" {
				dests = append(dests, p)
			}
		}
		if addr := strings.TrimSpace(other.Address); addr != "" {
			dests = append(dests, addr+"/32")
		}
		for _, dst := range dests {
			rules = append(rules, rt.PolicyTransitQoSRule{
				Destination: dst,
				Delay:       delay,
				Jitter:      jitter,
			})
		}
	}
	if len(rules) == 0 && defaultDelay == "" {
		return nil
	}
	if len(rules) > 1 {
		sort.Slice(rules, func(i, j int) bool {
			return rules[i].Destination < rules[j].Destination
		})
	}
	out := &rt.PolicyTransitQoS{
		Delay:  defaultDelay,
		Jitter: defaultJitter,
	}
	if len(rules) > 0 {
		out.Rules = rules
	}
	return out
}
