import { useQuery } from "@tanstack/react-query";
import apiClient from "@/lib/api";
import * as aiApi from "@/lib/aiApi";

export const aiProjectKeys = {
  all: ["ai-projects"] as const,
};

export const useMyAiProjects = () => {
  return useQuery({
    queryKey: aiProjectKeys.all,
    queryFn: () => aiApi.listProjects(),
    enabled: apiClient.isAuthenticated(),
    staleTime: 0,
    retry: false,
  });
};
